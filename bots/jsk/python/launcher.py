from __future__ import annotations

import argparse
import json
import subprocess
import sys
import threading
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]


def load_config(path: Path) -> dict:
    with path.open("r", encoding="utf-8") as f:
        return json.load(f)


def write_runtime_config(config: dict, source_path: Path) -> Path:
    runtime_dir = ROOT / "runtime"
    runtime_dir.mkdir(exist_ok=True)
    path = runtime_dir / "bot.runtime.json"
    config["__persistPath"] = str(source_path.resolve())
    with path.open("w", encoding="utf-8") as f:
        json.dump(config, f, indent=2)
    return path


def apply_overrides(config: dict, args: argparse.Namespace) -> dict:
    connection = config.setdefault("connection", {})
    combat = config.setdefault("combat", {})

    for key in ("host", "port", "username", "auth", "version"):
        value = getattr(args, key)
        if value is not None:
            connection[key] = value

    if args.mode:
        combat["mode"] = args.mode
    if args.no_combat:
        combat["enabled"] = False

    return config


def pump_output(process: subprocess.Popen[str]) -> None:
    assert process.stdout is not None
    for line in process.stdout:
        print(line.rstrip())


def main() -> int:
    parser = argparse.ArgumentParser(description="Python launcher for the Mineflayer PvP bot.")
    parser.add_argument("--config", type=Path, default=ROOT / "config" / "bot.json")
    parser.add_argument("--host")
    parser.add_argument("--port", type=int)
    parser.add_argument("--username")
    parser.add_argument("--auth", choices=["offline", "microsoft"])
    parser.add_argument("--version")
    parser.add_argument("--mode", choices=["mixed", "crit_only", "crit_combo", "strafe_combo", "ws_combo"])
    parser.add_argument("--no-combat", action="store_true")
    args = parser.parse_args()

    config = apply_overrides(load_config(args.config), args)
    runtime_config = write_runtime_config(config, args.config)

    command = ["node", str(ROOT / "src" / "index.js"), "--config", str(runtime_config)]
    process = subprocess.Popen(
        command,
        cwd=ROOT,
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        bufsize=1,
    )

    output_thread = threading.Thread(target=pump_output, args=(process,), daemon=True)
    output_thread.start()

    print("Python controller ready. Commands: follow, standby, guard, attack <player|nearest|random>, attack random teleport, stop attack, kill <player|nearest|random>, stop kill, rtp, kitpvp, selectkit, start, stop, mode mixed|crit_only|crit_combo|strafe_combo|ws_combo, group1 kill <player>, group2 kill <player>, group1 regroup, group2 regroup, status, armor, refill, gap, buff, web, cst, wb, pwater, lava, plava, block, captcha, chat <msg>, cmd <command>, quit")
    try:
        while process.poll() is None:
            line = input("> ")
            if process.stdin is None:
                break
            process.stdin.write(line + "\n")
            process.stdin.flush()
            if line.strip().lower() in {"quit", "exit"}:
                break
    except (KeyboardInterrupt, EOFError):
        if process.stdin:
            process.stdin.write("quit\n")
            process.stdin.flush()

    return process.wait(timeout=10)


if __name__ == "__main__":
    raise SystemExit(main())
