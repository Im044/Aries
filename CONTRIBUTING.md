# Contributing to Aries

Thank you for contributing to **Aries**!

## Development Setup

```powershell
git clone https://github.com/Im044/Aries.git
cd Aries
uv sync --python 3.12 --extra dev --extra voice
cd frontend && npm install && npm run build && cd ..
```

## Pull Request & Commit Standards

1. Fork or branch from `main` (e.g. `feat/<feature>` or `fix/<issue>`).
2. Keep commits focused and atomic (`feat:`, `fix:`, `docs:`, `test:`, `chore:`).
3. Run quality checks before pushing:
   ```powershell
   uv run ruff check src tests
   uv run ruff format --check src tests
   uv run pytest tests/ -q
   ```
4. Never commit `.env`, API keys, tokens, or personal data.
5. By submitting a contribution, you agree that it is licensed under the project's **Apache License 2.0** (see [LICENSE](LICENSE) and [NOTICE](NOTICE)).
