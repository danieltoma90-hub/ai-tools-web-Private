import os
import re
import tempfile
import threading
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from pathlib import Path

from auth import get_supabase

BUCKET = "documents"
# "context" tine fisierele de Context Proiect reutilizabile — nu sunt documente
# generate, dar traiesc in acelasi bucket ca sa mosteneasca gratuit listarea,
# semnarea si stergerea cu verificare de proprietar.
ALLOWED_TOOLS = {"minuta", "mockup", "scenarii", "context", "training", "scop-core", "asistent-minuta"}
UPLOADS_BUCKET = "uploads"
UPLOAD_TOOLS_EXT = {
    "scenarii": {".docx"},
    "mockup": {".docx", ".xlsx"},
    "training": {".docx"},
    "minuta": {".vtt", ".docx"},
    # .json: minutele de ședință, care circulă ca JSON structurat înainte să devină document
    "scop-core": {".docx", ".json"},
}
UPLOAD_MAX_BYTES = 52_428_800  # 50MB — maximul planului free Supabase


def _safe_filename(filename: str) -> str:
    """Strip path separators and dangerous sequences; keep only the basename."""
    name = Path(filename).name
    if not name or ".." in name or re.search(r"[/\\:\x00]", name):
        raise ValueError(f"Filename invalid: {filename!r}")
    return name


def _safe_email(email: str) -> str:
    """Sanitize email address for use as a storage path component."""
    clean = re.sub(r"[^\w.\-@]", "_", email).strip("_")
    return clean or "anonymous"


def upload_file(local_path: Path, tool: str, filename: str, user_email: str = "anonymous") -> str:
    """Uploadează fișierul în Supabase Storage sub {tool}/{user_email}/{filename}."""
    if tool not in ALLOWED_TOOLS:
        raise ValueError(f"Tool necunoscut: {tool!r}")
    safe_name = _safe_filename(filename)
    safe_owner = _safe_email(user_email)
    sb = get_supabase()
    storage_path = f"{tool}/{safe_owner}/{safe_name}"
    with open(local_path, "rb") as f:
        sb.storage.from_(BUCKET).upload(storage_path, f, {"upsert": "true"})
    invalideaza_listarea()
    return storage_path


def download_document(storage_path: str) -> Path:
    """Descarcă un obiect din bucket-ul 'documents' într-un fișier temporar.

    Spre deosebire de `download_upload`, obiectul RĂMÂNE în storage: contextele
    de proiect se refolosesc la fiecare ședință.
    """
    parts = storage_path.split("/")
    if (
        len(parts) < 2
        or parts[0] not in ALLOWED_TOOLS
        or any(p in ("", ".", "..") for p in parts)
        or "\\" in storage_path
    ):
        raise ValueError(f"Cale invalidă: {storage_path!r}")

    sb = get_supabase()
    data = sb.storage.from_(BUCKET).download(storage_path)
    suffix = Path(parts[-1]).suffix or ".docx"
    fd, tmp_name = tempfile.mkstemp(suffix=suffix)
    with os.fdopen(fd, "wb") as f:
        f.write(data)
    return Path(tmp_name)


# Pagina Acasă se reîmprospătează la 30 de secunde pe fiecare tab deschis, iar o
# listare completă înseamnă câte un apel Supabase pe fiecare folder de utilizator.
# Documentele se schimbă doar prin upload_file și delete_file, care golesc cache-ul,
# deci o listare păstrată scurt timp nu ascunde nimic din ce s-a generat aici.
LISTARE_TTL_S = 60
_listari: dict[str, tuple[float, list[dict]]] = {}
_listari_lock = threading.Lock()


def invalideaza_listarea() -> None:
    with _listari_lock:
        _listari.clear()


def list_files(tool: str | None = None) -> list[dict]:
    """Listarea din `_listeaza`, păstrată `LISTARE_TTL_S` secunde. Întoarce copii:
    apelanții pot adăuga câmpuri fără să schimbe ce văd ceilalți."""
    cheie = tool or "*"
    with _listari_lock:
        intrare = _listari.get(cheie)
    if intrare is None or time.monotonic() - intrare[0] > LISTARE_TTL_S:
        intrare = (time.monotonic(), _listeaza(tool))
        with _listari_lock:
            _listari[cheie] = intrare
    return [dict(f) for f in intrare[1]]


def _listeaza(tool: str | None = None) -> list[dict]:
    """Listează fișierele din bucket, opțional filtrate pe tool.

    Structura bucket: {tool}/{user_email}/{filename}
    Acceptă și vechea structură flat {tool}/{filename} (legacy).
    Listările pe foldere ruleaza in paralel (fiecare e un HTTP round-trip).
    """
    sb = get_supabase()
    tools = [tool] if tool else sorted(ALLOWED_TOOLS)
    all_files = []

    def _list_folder(path: str) -> list[dict]:
        try:
            return sb.storage.from_(BUCKET).list(path)
        except Exception:
            return []

    with ThreadPoolExecutor(max_workers=8) as pool:
        tool_items = dict(zip(tools, pool.map(_list_folder, tools)))

        subfolders: list[tuple[str, str]] = []  # (tool, owner_email)
        for t in tools:
            for item in tool_items[t]:
                name = item.get("name", "")
                if not name:
                    continue
                meta = item.get("metadata") or {}
                if meta.get("size"):
                    # Fisier direct in folderul tool (structura legacy flat)
                    item["tool"] = t
                    item["owner"] = "—"
                    item["storage_path"] = f"{t}/{name}"
                    all_files.append(item)
                else:
                    subfolders.append((t, name))

        sub_results = pool.map(
            _list_folder, [f"{t}/{owner}" for t, owner in subfolders]
        )
        for (t, owner_email), sub_items in zip(subfolders, sub_results):
            for f in sub_items:
                if not f.get("name") or not (f.get("metadata") or {}).get("size"):
                    continue
                f["tool"] = t
                f["owner"] = owner_email
                f["storage_path"] = f"{t}/{owner_email}/{f['name']}"
                all_files.append(f)

    return sorted(all_files, key=lambda x: x.get("created_at", ""), reverse=True)


# Supabase free tier: 1 GB de storage per proiect (override prin env)
STORAGE_QUOTA_MB = int(os.environ.get("STORAGE_QUOTA_MB", "1024"))


def get_storage_usage(documents_files: list[dict] | None = None) -> dict:
    """Spatiul ocupat (bytes) in bucket-urile documents + uploads vs cota.

    documents_files: listarea deja obtinuta (evita un al doilea set de
    round-trip-uri cand apelantul are deja list_files()).
    """
    if documents_files is None:
        documents_files = list_files()
    used = sum((f.get("metadata") or {}).get("size", 0) for f in documents_files)

    sb = get_supabase()
    for t in UPLOAD_TOOLS_EXT:
        try:
            items = sb.storage.from_(UPLOADS_BUCKET).list(t)
        except Exception:
            continue
        used += sum((i.get("metadata") or {}).get("size", 0) for i in items)

    quota = STORAGE_QUOTA_MB * 1024 * 1024
    return {
        "used_bytes": used,
        "quota_bytes": quota,
        "percent": round(used / quota * 100, 1) if quota else 0.0,
    }


def get_signed_url(storage_path: str, expires_in: int = 3600) -> str:
    """Generează URL temporar de download (valid expires_in secunde)."""
    sb = get_supabase()
    result = sb.storage.from_(BUCKET).create_signed_url(storage_path, expires_in)
    return result["signedURL"]


def get_signed_urls(storage_paths: list[str], expires_in: int = 3600) -> dict[str, str]:
    """URL-uri temporare de download pentru mai multe fișiere, într-UN singur
    apel API (per-fisier ar insemna un round-trip de ~0.5s fiecare)."""
    if not storage_paths:
        return {}
    sb = get_supabase()
    results = sb.storage.from_(BUCKET).create_signed_urls(storage_paths, expires_in)
    urls: dict[str, str] = {}
    for path, item in zip(storage_paths, results):
        if item.get("error"):
            continue
        url = item.get("signedURL") or item.get("signedUrl") or item.get("signed_url") or ""
        # raspunsul batch poate returna path-uri relative — le facem absolute
        if url.startswith("/"):
            base = os.environ.get("SUPABASE_URL", "").rstrip("/")
            url = f"{base}/storage/v1{url}"
        urls[item.get("path") or path] = url
    return urls


def delete_file(storage_path: str) -> None:
    """Șterge un fișier din Supabase Storage."""
    sb = get_supabase()
    sb.storage.from_(BUCKET).remove([storage_path])
    invalideaza_listarea()


# Bucket separat pentru rezultate calculate o data si refolosite mereu. Nu sta
# in 'documents': acolo ajung documentele utilizatorilor, listate in Repository.
CACHE_BUCKET = "cache"
_cache_bucket_ready = False


def ensure_cache_bucket() -> None:
    global _cache_bucket_ready
    if _cache_bucket_ready:
        return
    sb = get_supabase()
    existing = {getattr(b, "name", None) or getattr(b, "id", "") for b in sb.storage.list_buckets()}
    if CACHE_BUCKET not in existing:
        sb.storage.create_bucket(CACHE_BUCKET, options={"public": False})
    _cache_bucket_ready = True


def cache_citeste(cale: str) -> bytes | None:
    """Continutul din cache, sau None daca nu exista. Nu ridica exceptii."""
    try:
        ensure_cache_bucket()
        return get_supabase().storage.from_(CACHE_BUCKET).download(cale)
    except Exception:
        return None


def cache_scrie(cale: str, continut: bytes) -> None:
    """Salveaza in cache. Esecul nu opreste nimic — se recalculeaza data viitoare."""
    try:
        ensure_cache_bucket()
        get_supabase().storage.from_(CACHE_BUCKET).upload(
            cale, continut, {"upsert": "true", "content-type": "application/json"}
        )
    except Exception:
        pass


_uploads_bucket_ready = False


def ensure_uploads_bucket() -> None:
    """Creează bucket-ul privat 'uploads' dacă lipsește. Idempotent, memoizat per proces.

    Curăță best-effort obiectele orfane mai vechi de 24h (upload-uri abandonate
    înainte de estimate — fluxul normal șterge obiectul la download).
    """
    global _uploads_bucket_ready
    if _uploads_bucket_ready:
        return
    sb = get_supabase()
    existing = {getattr(b, "name", None) or getattr(b, "id", "") for b in sb.storage.list_buckets()}
    if UPLOADS_BUCKET not in existing:
        sb.storage.create_bucket(
            UPLOADS_BUCKET,
            options={"public": False, "file_size_limit": UPLOAD_MAX_BYTES},
        )
    _cleanup_old_uploads(sb)
    _uploads_bucket_ready = True


def _cleanup_old_uploads(sb, max_age_hours: int = 24) -> None:
    """Șterge obiectele orfane mai vechi de max_age_hours din bucket-ul uploads. Best-effort."""
    cutoff = datetime.now(timezone.utc) - timedelta(hours=max_age_hours)
    for folder in UPLOAD_TOOLS_EXT:
        try:
            items = sb.storage.from_(UPLOADS_BUCKET).list(folder)
        except Exception:
            continue
        stale = []
        for item in items:
            created = item.get("created_at", "")
            try:
                created_dt = datetime.fromisoformat(created.replace("Z", "+00:00"))
            except (ValueError, AttributeError, TypeError):
                continue
            if created_dt < cutoff:
                stale.append(f"{folder}/{item['name']}")
        if stale:
            try:
                sb.storage.from_(UPLOADS_BUCKET).remove(stale)
            except Exception:
                pass


def create_upload_url(tool: str, filename: str) -> dict:
    """URL semnat de upload pentru fișierul-sursă al unui tool. Obiect: {tool}/{uuid}{ext}."""
    allowed = UPLOAD_TOOLS_EXT.get(tool)
    if allowed is None:
        raise ValueError(f"Tool necunoscut pentru upload: {tool!r}")
    ext = Path(_safe_filename(filename)).suffix.lower()
    if ext not in allowed:
        raise ValueError(f"Extensie neacceptată pentru {tool}: {ext or '(fără extensie)'}")

    ensure_uploads_bucket()
    storage_path = f"{tool}/{uuid.uuid4().hex}{ext}"
    sb = get_supabase()
    signed = sb.storage.from_(UPLOADS_BUCKET).create_signed_upload_url(storage_path)
    return {
        "storage_path": storage_path,
        "signed_url": signed["signed_url"],
        "token": signed["token"],
    }


def download_upload(storage_path: str) -> Path:
    """Descarcă un fișier-sursă din bucket-ul 'uploads' într-un temp local și șterge obiectul.

    Storage-ul e releu, nu depozit: după descărcare obiectul dispare (best-effort).
    """
    parts = storage_path.split("/")
    allowed_exts = {ext for exts in UPLOAD_TOOLS_EXT.values() for ext in exts}
    if (
        len(parts) != 2
        or parts[0] not in UPLOAD_TOOLS_EXT
        or parts[1] in ("", ".", "..")
        or "%" in storage_path
        or "\\" in storage_path
        or Path(parts[1]).suffix.lower() not in allowed_exts
    ):
        raise ValueError(f"Cale de upload invalidă: {storage_path!r}")

    sb = get_supabase()
    data = sb.storage.from_(UPLOADS_BUCKET).download(storage_path)

    fd, tmp_name = tempfile.mkstemp(suffix=Path(storage_path).suffix)
    os.close(fd)
    path = Path(tmp_name)
    path.write_bytes(data)

    try:
        sb.storage.from_(UPLOADS_BUCKET).remove([storage_path])
    except Exception:
        pass  # obiect orfan — inofensiv, bucketul e doar releu
    return path
