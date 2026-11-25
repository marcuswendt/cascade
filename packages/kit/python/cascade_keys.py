"""API keys for Cascade stages: the Python twin of @field/cascade-kit/keys.

A key name resolves as: process env, then <project>/.env (an override, only if
the project sets one), then the shared store ~/Documents/Cascade/commons/.env
(or $CASCADE_SHARED_ENV). Stages run with the project as the working directory.
Values go to the caller that needs them; never print one.
"""
from __future__ import annotations

import os


def shared_env_path():
    return os.environ.get("CASCADE_SHARED_ENV", "").strip() or os.path.join(
        os.path.expanduser("~"), "Documents", "Cascade", "commons", ".env")


def parse_env_file(path):
    out = {}
    if not os.path.exists(path):
        return out
    with open(path, encoding="utf-8") as fh:
        for raw in fh:
            line = raw.strip()
            if line.startswith("export "):
                line = line[7:].strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            name, value = line.split("=", 1)
            value = value.strip()
            if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'":
                value = value[1:-1]
            if name.strip() and value:
                out[name.strip()] = value
    return out


def resolve_key(names, project="."):
    """(name, value, source) for the first name that resolves, else None. source: env | project | shared."""
    if isinstance(names, str):
        names = [names]
    project_file = os.path.join(project, ".env")
    shared_file = shared_env_path()
    # The shared store's own project (commons) has no override: its .env is the store.
    same = os.path.exists(project_file) and os.path.exists(shared_file) and os.path.samefile(project_file, shared_file)
    project_env = {} if same else parse_env_file(project_file)
    shared_env = parse_env_file(shared_file)
    for name in names:
        value = os.environ.get(name, "").strip()
        if value:
            return name, value, "env"
        if project_env.get(name):
            return name, project_env[name], "project"
        if shared_env.get(name):
            return name, shared_env[name], "shared"
    return None


def require_key(names, project="."):
    found = resolve_key(names, project)
    if found:
        return found[1]
    listed = " or ".join([names] if isinstance(names, str) else names)
    raise RuntimeError(f"no {listed}: set it in the environment, in the project's .env, or in the shared store ({shared_env_path()})")
