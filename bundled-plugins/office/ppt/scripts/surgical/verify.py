#!/usr/bin/env python3
"""改完之后回答两个问题：包还好着吗？我是不是只改了我想改的文本节点？

    python3 verify.py --self "<deck.pptx>"                  # 结构自检
    python3 verify.py --before old.pptx --after new.pptx    # 与改前对照
    python3 verify.py --before old.pptx --after new.pptx --manifest new.pptx.verify.json

`--manifest` 使用 edit.py -o --merge-candidate 写出的精确操作清单：源/候选完整哈希必须匹配，
候选必须等于在源包上仅重放这些文本操作的结果。其他模式保留原有行为。

退出码非 0 = 有问题，别把这次改动当成功交付。
"""

from __future__ import annotations

import argparse
import hashlib
import json
import sys
import xml.etree.ElementTree as ET
import zipfile

from pptx_parts import (
    addin_markers,
    census,
    census_of,
    dropped,
    package_problems,
    read_slides,
    repack,
    rewrite_paragraph,
    untouched_parts_identical,
)


def self_check(path: str) -> list[str]:
    problems: list[str] = []
    with zipfile.ZipFile(path) as zf:
        broken = zf.testzip()
        if broken is not None:
            problems.append(f"zip 校验失败，第一个坏条目：{broken}")
        for name in zf.namelist():
            if not name.endswith(".xml") and not name.endswith(".rels"):
                continue
            try:
                ET.fromstring(zf.read(name))
            except ET.ParseError as error:
                problems.append(f"{name} XML 解析失败：{error}")
        counts = census(zf)
        if counts.get("ppt/slides/", 0) == 0:
            problems.append("一页都没有（ppt/slides/slideN.xml 缺失）")
    problems += package_problems(path)
    return problems


def _sha256(path: str) -> str:
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _expected_parts(before: str, operations: list[dict]) -> dict[str, bytes]:
    slides = read_slides(before)
    by_part = {slide.part: slide for slide in slides}
    grouped: dict[str, list[tuple[int, object, str]]] = {}
    seen: set[str] = set()
    for operation in operations:
        if not isinstance(operation, dict) or not isinstance(operation.get("id"), str) or not isinstance(operation.get("text"), str):
            raise ValueError("清单含无效文本操作")
        pid = operation["id"]
        if pid in seen:
            raise ValueError(f"清单重复修改 {pid}")
        seen.add(pid)
        matches = [(slide, para) for slide in slides for para in slide.paragraphs if para.pid == pid]
        if len(matches) != 1:
            raise ValueError(f"清单段落 {pid} 在源文件中不唯一")
        slide, para = matches[0]
        if operation.get("part") != slide.part:
            raise ValueError(f"清单段落 {pid} 的部件不符")
        grouped.setdefault(slide.part, []).append((para.line_ranges[0][0], para, operation["text"]))
    expected: dict[str, bytes] = {}
    for part, changes in grouped.items():
        xml = by_part[part].xml
        for _, para, text in sorted(changes, key=lambda item: item[0], reverse=True):
            xml = rewrite_paragraph(xml, para.line_ranges, text)
        expected[part] = xml
    return expected


def verify_manifest(before: str, after: str, manifest_path: str) -> list[str]:
    try:
        with open(manifest_path, encoding="utf-8") as handle:
            manifest = json.load(handle)
    except (OSError, json.JSONDecodeError) as error:
        return [f"读取校验清单失败：{error}"]
    if manifest.get("version") != 1 or not isinstance(manifest.get("operations"), list) or not manifest["operations"]:
        return ["校验清单版本或操作列表无效"]
    if manifest.get("source", {}).get("sha256") != _sha256(before):
        return ["源文件完整哈希不符"]
    if manifest.get("output", {}).get("sha256") != _sha256(after):
        return ["候选完整哈希不符"]
    try:
        expected = _expected_parts(before, manifest["operations"])
    except (ValueError, KeyError, TypeError) as error:
        return [f"精确操作清单无法重放：{error}"]
    problems: list[str] = []
    with zipfile.ZipFile(before) as source, zipfile.ZipFile(after) as candidate:
        source_names = source.namelist()
        candidate_names = candidate.namelist()
        if len(source_names) != len(set(source_names)) or len(candidate_names) != len(set(candidate_names)):
            return ["包内含重复部件名"]
        if set(source_names) != set(candidate_names):
            problems.append("部件集合发生变化")
        for name in sorted(set(source_names) & set(candidate_names)):
            wanted = expected.get(name, source.read(name))
            if candidate.read(name) != wanted:
                problems.append(f"未授权变化：{name}")
    return problems


def main() -> int:
    parser = argparse.ArgumentParser(description="pptx 改动后的结构与内容核对")
    parser.add_argument("--self", dest="self_path", default=None)
    parser.add_argument("--before", default=None)
    parser.add_argument("--after", default=None)
    parser.add_argument("--manifest", default=None)
    args = parser.parse_args()

    failed = False
    target = args.self_path or args.after
    if target is None:
        parser.error("至少要给 --self 或 --after")
    if args.manifest and not (args.before and args.after):
        parser.error("--manifest 需要同时提供 --before 与 --after")

    problems = self_check(target)
    if problems:
        failed = True
        print("结构自检不过：")
        for problem in problems:
            print(f"  ✗ {problem}")
    else:
        print(f"结构自检通过：{target}")
    markers = addin_markers(target)
    if markers:
        print("这份文件带加载项 / 扩展内容：" + ", ".join(markers) + "（surgical 改法会原样保留它们）")

    if args.manifest:
        exact_problems = verify_manifest(args.before, args.after, args.manifest)
        if exact_problems:
            failed = True
            print("精确操作校验失败：")
            for problem in exact_problems:
                print(f"  ✗ {problem}")
        else:
            print("✓ 精确操作校验通过")
        return 1 if failed else 0

    if args.before and args.after:
        before = census_of(args.before)
        after = census_of(args.after)
        lost = dropped(before, after)
        if lost:
            failed = True
            print(f"✗ 部件丢失：{lost}")
        else:
            print("✓ 部件类别无减少")
        if before.get("ppt/slides/") != after.get("ppt/slides/"):
            failed = True
            print(f"✗ 页数变了：{before.get('ppt/slides/')} → {after.get('ppt/slides/')}")
        try:
            slides_before = read_slides(args.before)
            slides_after = read_slides(args.after)
        except ValueError as error:
            print(f"✗ 无法按放映顺序比对页面：{error}")
            return 1
        text_before = {s.number: [p.text for p in s.paragraphs] for s in slides_before}
        text_after = {s.number: [p.text for p in s.paragraphs] for s in slides_after}
        changed = sorted(n for n in text_after if text_before.get(n) != text_after[n])
        untouched = sorted(n for n in text_after if text_before.get(n) == text_after[n])
        print(f"✓ 文本有变化的页：{changed or '（无）'}；一字未动的页：{len(untouched)} 页")
        changed_parts = {s.part for s in slides_after if s.number in changed}
        diverged = untouched_parts_identical(args.before, args.after, changed_parts)
        if diverged:
            failed = True
            print(f"✗ 未点名的条目被改动了：{diverged[:5]}{' …' if len(diverged) > 5 else ''}")
        else:
            print("✓ 未点名的条目字节全等")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
