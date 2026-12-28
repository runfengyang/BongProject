#!/usr/bin/env python3
"""恢复单个明确 PPTX/Deck 冲突；不会扫描或批量恢复历史文件。

inspect 只读查询；export_draft 另存工作副本修改稿；commit_merge 提交带
edit.py -o 精确清单的候选。长任务由桌面立即返回 running，本脚本自动 poll
（poll 请求仅携带 op / client_id / action / job_id）。

退出码：0 = draft_saved/merge_saved；2 = unsaved/stale/needs_choice；
1 = 参数、通道、授权或协议失败。
"""

from __future__ import annotations

import argparse
import json
import os
import socket
import sys
import time

OP = "slides_deck_recovery_v1"
CLIENT_ID = "pptx-recovery"
POLL_INTERVAL_S = 2.0


def exchange(endpoint: str, payload: dict) -> dict:
    """发一行 JSON、收一行 JSON。每次调用都是新连接（服务端一问一答后即关闭）。"""
    line = (json.dumps(payload, ensure_ascii=False) + "\n").encode("utf-8")
    if os.name == "nt":
        with open(endpoint, "r+b", buffering=0) as pipe:
            pipe.write(line)
            return json.loads(_read_line(pipe))
    sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    try:
        sock.settimeout(10)
        sock.connect(endpoint)
        sock.sendall(line)
        return json.loads(_read_line(sock))
    finally:
        sock.close()


def _read_line(io_obj) -> str:
    buf = bytearray()
    while True:
        chunk = io_obj.read(1) if hasattr(io_obj, "read") else io_obj.recv(1)
        if not chunk:
            break
        if chunk == b"\n":
            break
        buf += chunk
        if len(buf) > 64 * 1024:
            raise RuntimeError("response too large")
    return buf.decode("utf-8")


def parser() -> argparse.ArgumentParser:
    result = argparse.ArgumentParser(description="恢复单个 PPTX/Deck 冲突")
    result.add_argument("action", choices=["inspect", "export_draft", "commit_merge", "poll"])
    result.add_argument("--root")
    result.add_argument("--pptx")
    result.add_argument("--deck-dir")
    result.add_argument("--pptx-sha")
    result.add_argument("--deck-sha")
    result.add_argument("--job-id")
    result.add_argument("--candidate")
    result.add_argument("--candidate-sha256")
    result.add_argument("--manifest")
    result.add_argument("--timeout", type=float, default=180.0)
    return result


def poll_payload(job_id: str) -> dict:
    return {"op": OP, "client_id": CLIENT_ID, "action": "poll", "job_id": job_id}


def payload(args: argparse.Namespace) -> dict:
    if args.action == "poll":
        if not args.job_id:
            raise ValueError("poll 需要 --job-id")
        return poll_payload(args.job_id)
    if not all([args.root, args.pptx, args.deck_dir, args.pptx_sha, args.deck_sha]):
        raise ValueError(f"{args.action} 需要 --root --pptx --deck-dir --pptx-sha --deck-sha")
    body = {
        "op": OP,
        "client_id": CLIENT_ID,
        "action": args.action,
        "root": os.path.abspath(args.root),
        "pptx_path": os.path.abspath(args.pptx),
        "deck_dir": os.path.abspath(args.deck_dir),
        "pptx_sha": args.pptx_sha,
        "deck_sha": args.deck_sha,
    }
    if args.action == "commit_merge":
        if not (args.candidate and args.candidate_sha256 and args.manifest):
            raise ValueError("commit_merge 需要 --candidate --candidate-sha256 --manifest")
        body["candidate_path"] = os.path.abspath(args.candidate)
        body["candidate_sha256"] = args.candidate_sha256
        body["manifest_path"] = os.path.abspath(args.manifest)
    return body


def main() -> int:
    args = parser().parse_args()
    endpoint = os.environ.get("KIMI_WORK_CONTEXT_IPC", "").strip()
    if not endpoint:
        print("KIMI_WORK_CONTEXT_IPC 未设置：桌面端上下文通道不可用", file=sys.stderr)
        return 1
    try:
        body = payload(args)
    except ValueError as error:
        print(str(error), file=sys.stderr)
        return 1
    deadline = time.monotonic() + args.timeout
    while True:
        try:
            response = exchange(endpoint, body)
        except Exception as error:
            print(f"恢复请求失败（桌面端通道异常）: {error}", file=sys.stderr)
            return 1
        if "error" in response:
            print(json.dumps(response, ensure_ascii=False), file=sys.stderr)
            return 1
        status = response.get("status")
        if status == "running":
            if time.monotonic() >= deadline:
                print(json.dumps({"status": "unsaved", "reason": "timeout"}, ensure_ascii=False), file=sys.stderr)
                return 2
            body = poll_payload(response["jobId"])
            time.sleep(POLL_INTERVAL_S)
            continue
        print(json.dumps(response, ensure_ascii=False))
        return 0 if status in ("draft_saved", "merge_saved") else 2


if __name__ == "__main__":
    sys.exit(main())
