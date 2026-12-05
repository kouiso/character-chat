#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.10"
# ///
"""撮影スクリプトが実物を撮ったかを調べる（偽物よけ）。

使い方:
  uv run --script check-source.py <撮影スクリプト> [--transcript <セッションの jsonl>]

撮影スクリプトの本文と、任意で渡したセッション記録の tool_use の入力
（browser_run_code_unsafe / browser_evaluate）を、fake-source-patterns.txt の正規表現で調べる。
1つも当たらなければ「clean」を出して 0 で終わる。当たれば「FAKE」と当たった語を出して 1 で終わる。
アシスタントの地の文は調べない（説明文中の「route」で誤って止めないため）。
"""
import argparse
import json
import os
import re
import sys

PATTERN_FILE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "fake-source-patterns.txt")
TRANSCRIPT_TOOLS = ("browser_run_code_unsafe", "browser_evaluate")


def load_patterns():
    try:
        with open(PATTERN_FILE, encoding="utf-8") as f:
            pats = [ln.strip() for ln in f if ln.strip() and not ln.lstrip().startswith("#")]
    except OSError as e:
        sys.exit(f"差し替え検査の一覧が読めないので止める: {PATTERN_FILE} ({e})")
    if not pats:
        sys.exit(f"差し替え検査の一覧が空なので止める: {PATTERN_FILE}")
    return [re.compile(p) for p in pats]


def scan_text(text, pats):
    return sorted({m.group(0) for p in pats for m in p.finditer(text)})


def scan_transcript(path, pats):
    hits = []
    with open(path, encoding="utf-8", errors="replace") as f:
        for line in f:
            try:
                obj = json.loads(line)
            except ValueError:
                continue
            msg = obj.get("message") if isinstance(obj, dict) else None
            content = msg.get("content") if isinstance(msg, dict) else None
            if not isinstance(content, list):
                continue
            for block in content:
                if (isinstance(block, dict) and block.get("type") == "tool_use"
                        and str(block.get("name", "")).endswith(TRANSCRIPT_TOOLS)):
                    hits += scan_text(json.dumps(block.get("input", {}), ensure_ascii=False), pats)
    return sorted(set(hits))


def main():
    ap = argparse.ArgumentParser(description="撮影スクリプトが応答の差し替えや実アプリでないページを使っていないか調べる")
    ap.add_argument("script", help="画像や動画を撮ったスクリプト")
    ap.add_argument("--transcript", help="撮影したセッションの記録 jsonl（任意）")
    a = ap.parse_args()

    pats = load_patterns()
    try:
        with open(a.script, encoding="utf-8", errors="replace") as f:
            hits = scan_text(f.read(), pats)
    except OSError as e:
        sys.exit(f"撮影スクリプトが読めない: {a.script} ({e})")
    if a.transcript:
        if not os.path.isfile(a.transcript):
            sys.exit(f"セッションの記録が無い: {a.transcript}")
        hits = sorted(set(hits + scan_transcript(a.transcript, pats)))

    if hits:
        print("FAKE: " + ", ".join(hits))
        print("この撮影は応答の差し替えか実アプリでないページを使っている。注釈を入れず、実物で撮り直す。")
        sys.exit(1)
    print("clean")


if __name__ == "__main__":
    main()
