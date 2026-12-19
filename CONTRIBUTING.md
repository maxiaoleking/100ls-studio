# Contributing to 100LS Studio

Thanks for your interest in improving **100LS Studio**!

## Development Setup

### Backend (FastAPI + SQLAlchemy + Alembic)
```bash
cd backend
python3 -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
PYTHONPATH=. pytest -q
```

### Frontend (React + TypeScript + Vite + Tailwind)
```bash
cd frontend
npm ci
npm run build
```

`npm run build` automatically enforces:
1. TypeScript type checking (`tsc`)
2. Design-token & WCAG contrast lint (`scripts/check-tokens.mjs`)
3. UI sanity assertions (`scripts/check-ui.mjs`)
4. Production Vite build + Service Worker precache injection

## Adding a New Target Language Plugin

1. Create `backend/app/plugins/<lang_code>.py` implementing `LanguagePlugin` (`base.py`):
   - `tokenize(text)`
   - `lookup(surface, context)`
   - `normalize_for_diff(text)`
   - `asr_language()`
2. Register the plugin inside `backend/app/plugins/registry.py`.
3. Add unit tests under `backend/tests/test_language_plugin.py`.

Zero database schema migrations are required for new languages.

## Pull Request Checklist
- Keep changes minimal, focused, and well-tested.
- Never commit `.env`, API keys, copyrighted media/subtitles, or personal server IPs.
