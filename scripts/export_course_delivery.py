"""导出 Studio 课程的图谱、习题及已发布的视频切片。"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import sys
import tempfile
from typing import Any
from zipfile import ZIP_DEFLATED, ZIP_STORED, ZipFile

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "packages" / "backend"))

from src.models.course_video import CourseVideoManifest  # noqa: E402

COURSES = ROOT / "course-data" / "courses"
COURSE_ID_PATTERN = re.compile(r"[a-z0-9]+(?:-[a-z0-9]+)*")
MATURITY_LEVELS = {"初级", "中级", "高级", "卓越"}

FIELD_GUIDE = """`knowledge-graph.json` 是课程知识图谱。关联能力图谱时，包内含可由多门课程共享的 `ability-graph.json`。课程有已发布切片时，`clips/` 保存对应的 MP4。

## 图谱和节点

- `graphId` 是图谱的稳定标识，`graphName` 是显示名称，`graphVersion` 取课程包版本或修订号，`courseId` 是 Studio 的源课程标识。知识图谱含 `abilityGraphId` 时，它对应能力图谱的 `graphId`。
- 知识图谱的 `nodeType` 取值为 `cluster`（一级知识簇）、`knowledgePoint`（二级知识点）、`question`（三级习题）。能力图谱使用 `abilityDimension`（一级能力维度）、`ability`（二级具体能力）。题目层级用于展示分类，关联知识点预留在 `knowledgeRefs`，本批次统一传 `[]`。
- `attributes` 的值均为字符串。「描述」「摘要」「难度」「关键词」「能力内涵」「要点」「可观察表现」「对比」来自源课程。能力节点的「初级」「中级」「高级」「卓越」表示发展等级的描述。习题的「题目来源」记录原题库名称。
- 习题从指定题库筛选，要求原有知识点引用均属于当前课程。`question.type` 为原题型，`question.prompt` 和 `question.referenceAnswer` 分别保留原题干和参考答案的 Markdown。

## 关系类型

| `relationTypeName` | 起点 → 终点 |
| --- | --- |
| 包含 | 知识簇 → 知识点，或能力维度 → 具体能力 |
| 依赖 | 当前知识点 → 它所依赖的前置知识点 |
| 相关 | 当前知识点 → 源数据标注的相关知识点 |
| 学习顺序 | 建议先看的节点 → 建议接着看的节点 |

## 视频切片

- `videoSources` 为原视频标识和版本信息。`videoId` 为原视频标识，`title` 为视频名称，`originalFileName` 为原片文件名，`durationMs` 和 `sha256` 用于匹配原片版本。本批交付的媒体文件为切片。
- `videoSegments` 位于知识点节点上，一个节点可关联多个切片。每条包含 `videoId`、`clipId`、`title`、`startMs`、`endMs`、`clipPath` 和 `clipSha256`。目前未标注切片的知识点传 `[]`。
- `startMs` 和 `endMs` 为原视频时间轴上的整数毫秒，区间包含开始、排除结束。直接播放 MP4 时从该切片的零点开始。`clipPath` 相对于交付包根目录，`clipSha256` 为切片文件的 SHA-256。
"""


def read_json(path: Path) -> Any:
    return json.loads(path.read_text(encoding="utf-8-sig"))


def read_course(course_id: str) -> tuple[dict, dict]:
    if not COURSE_ID_PATTERN.fullmatch(course_id):
        raise ValueError(f"无效的课程包 ID：{course_id}")
    directory = COURSES / course_id
    meta = read_json(directory / "course.json")
    index = read_json(directory / "index.json")
    if meta["id"] != course_id or index.get("courseId", course_id) != course_id:
        raise ValueError(f"课程包 ID 不一致：{course_id}")
    return meta, index


def read_points(course_id: str, index: dict) -> list[dict]:
    points = []
    for item in index["points"]:
        if not COURSE_ID_PATTERN.fullmatch(item["id"]):
            raise ValueError(f"无效的知识点 ID：{course_id}/{item['id']}")
        point = read_json(COURSES / course_id / "points" / f"{item['id']}.json")
        if (point["id"], point["title"]) != (item["id"], item["title"]):
            raise ValueError(f"知识点详情和索引不一致：{course_id}/{item['id']}")
        points.append(point)
    return points


def make_attributes(item: dict, fields: tuple[tuple[str, str], ...]) -> list[dict]:
    attributes = []
    for key, label in fields:
        value = item.get(key)
        if value:
            text = "\n".join(value) if isinstance(value, list) else value
            if not isinstance(text, str):
                raise ValueError(f"节点属性必须是文本：{item['id']}/{key}")
            attributes.append({"attributeTypeName": label, "attributeContent": text})
    return attributes


def make_node(graph_id: str, item: dict, kind: str, level: int, attrs: list[dict]) -> dict:
    return {
        "nodeId": f"{graph_id}:{item['id']}",
        "nodeName": item["title"],
        "nodeLevel": level,
        "nodeType": kind,
        "attributes": attrs,
    }


def build_graph(course_id: str, graph_id: str, warnings: list[str], *, ability: bool = False) -> dict:
    if not graph_id.strip():
        raise ValueError("图谱 ID 不能为空")
    meta, index = read_course(course_id)
    points = read_points(course_id, index)
    clusters = {
        item["id"]: make_node(
            graph_id, item, "abilityDimension" if ability else "cluster", 1,
            make_attributes(item, (("description", "描述"),)),
        )
        for item in index["clusters"]
    }
    point_nodes = {}
    for point in points:
        attrs = make_attributes(point, (("shortSummary", "摘要"), ("keyTerms", "关键词")))
        if ability:
            attrs.extend(make_attributes(point, (
                ("coreIdea", "能力内涵"), ("principles", "要点"), ("applications", "可观察表现"),
            )))
            for entry in point.get("comparisons", []):
                parts = re.split(r"[：:]", entry, maxsplit=1)
                label, value = parts if len(parts) == 2 and parts[0] in MATURITY_LEVELS else ("对比", entry)
                attrs.append({"attributeTypeName": label, "attributeContent": value})
        else:
            attrs.extend(make_attributes(point, (("difficulty", "难度"),)))
        node = make_node(graph_id, point, "ability" if ability else "knowledgePoint", 2, attrs)
        if not ability:
            node["videoSegments"] = []
        point_nodes[point["id"]] = node

    for shared_id in clusters.keys() & point_nodes.keys():
        clusters[shared_id]["nodeId"] = f"{graph_id}:cluster:{shared_id}"
    nodes = [*clusters.values(), *point_nodes.values()]
    if (len(clusters) != len(index["clusters"]) or len(point_nodes) != len(points)
            or len({node["nodeId"] for node in nodes}) != len(nodes)):
        raise ValueError(f"图谱节点 ID 重复：{graph_id}")

    relations = []
    edge_keys = set()

    def add_relation(kind: str, source: dict, target: dict) -> None:
        relation_key = (source["nodeId"], target["nodeId"], kind)
        if relation_key in edge_keys:
            raise ValueError(f"图谱关系重复：{relation_key}")
        edge_keys.add(relation_key)
        relations.append({
            "relationTypeName": kind,
            "sourceNodeId": source["nodeId"],
            "sourceNodeName": source["nodeName"],
            "targetNodeId": target["nodeId"],
            "targetNodeName": target["nodeName"],
        })

    for point in points:
        node = point_nodes[point["id"]]
        for cluster_id in point.get("clusterIds") or [point["clusterId"]]:
            add_relation("包含", clusters[cluster_id], node)
        for field, relation_type in (("prerequisites", "依赖"), ("related", "相关")):
            for related_id in point.get(field) or []:
                if "courseId" not in index and field == "prerequisites" and related_id not in point_nodes:
                    warnings.append(f"`{course_id}:{point['id']}` 的前置引用「{related_id}」无对应节点，已从关系数组省略。")
                    continue
                add_relation(relation_type, node, point_nodes[related_id])

    sequences = index.get("sequences", {})
    for kind, section in (("cluster", clusters), ("point", point_nodes)):
        for edge in sequences.get(kind, []):
            add_relation("学习顺序", section[edge["fromId"]], section[edge["toId"]])

    version = meta.get("version") or meta.get("revision")
    return {
        "graphId": graph_id,
        "graphName": meta["title"],
        **({"graphVersion": str(version)} if version is not None else {}),
        "courseId": course_id,
        "nodes": nodes,
        "nodeRelations": relations,
    }


def add_course_questions(knowledge_graph: dict, question_bank_id: str, warnings: list[str]) -> None:
    bank, index = read_course(question_bank_id)
    course_id = knowledge_graph["courseId"]
    graph_id = knowledge_graph["graphId"]
    used_ids = {node["nodeId"] for node in knowledge_graph["nodes"]}
    for item in read_points(question_bank_id, index):
        referenced_courses = {ref["courseId"] for ref in item.get("knowledgeRefs", [])}
        if referenced_courses != {course_id}:
            continue
        node = make_node(graph_id, item, "question", 3, [
            {"attributeTypeName": "题目来源", "attributeContent": bank["title"]},
        ])
        if node["nodeId"] in used_ids:
            raise ValueError(f"习题节点 ID 重复：{node['nodeId']}")
        used_ids.add(node["nodeId"])
        node["question"] = {
            "type": item["subtitle"],
            "prompt": item["coreIdea"],
            "referenceAnswer": "\n\n".join(answer["a"] for answer in item["qa"]),
        }
        node["knowledgeRefs"] = []
        knowledge_graph["nodes"].append(node)
    if not any(node["nodeType"] == "question" for node in knowledge_graph["nodes"]):
        warnings.append(f"题库 `{question_bank_id}` 中暂无专属课程 `{course_id}` 的题目。")


def add_video_clips(knowledge_graph: dict, destination: Path) -> None:
    course_id = knowledge_graph["courseId"]
    graph_id = knowledge_graph["graphId"]
    video_dir = COURSES.parent / "videos" / course_id
    try:
        raw_manifest = read_json(video_dir / "manifest.json")
    except FileNotFoundError:
        return
    manifest = CourseVideoManifest.model_validate(raw_manifest)
    if manifest.courseId != course_id:
        raise ValueError("视频清单与待交付课程 ID 不一致")

    knowledge_graph["videoSources"] = [
        {"videoId": source.id, "title": source.title, "originalFileName": source.fileName,
         "durationMs": source.durationMs, "sha256": source.sha256}
        for source in manifest.sources
    ]
    knowledge_points = {
        node["nodeId"]: node for node in knowledge_graph["nodes"]
        if node["nodeType"] == "knowledgePoint"
    }
    if manifest.clips:
        (destination / "clips").mkdir()
    clip_hashes = {}
    for clip in manifest.clips:
        clip_path = f"clips/{clip.asset_id}.mp4"
        if clip_path not in clip_hashes:
            source = video_dir / clip_path
            with source.open("rb") as handle:
                if handle.read(8)[4:8] != b"ftyp":
                    raise ValueError(f"视频切片不是可识别的 MP4：{source.name}")
            target = destination / clip_path
            shutil.copyfile(source, target)
            with target.open("rb") as handle:
                clip_hashes[clip_path] = hashlib.file_digest(handle, "sha256").hexdigest()
        node = knowledge_points[f"{graph_id}:{clip.pointId}"]
        node["videoSegments"].append({
            "videoId": clip.videoId,
            "clipId": clip.asset_id,
            "title": clip.title,
            "startMs": clip.startMs,
            "endMs": clip.endMs,
            "clipPath": clip_path,
            "clipSha256": clip_hashes[clip_path],
        })


def export_delivery(
    output: Path,
    course_id: str,
    *,
    graph_id: str | None = None,
    ability_course_id: str | None = None,
    ability_graph_id: str | None = None,
    question_bank_id: str | None = None,
) -> None:
    output = output.absolute()
    if output.exists() or output.is_symlink():
        raise FileExistsError(f"交付路径已存在，请指定新路径：{output}")
    if ability_graph_id is not None and ability_course_id is None:
        raise ValueError("指定 --ability-graph-id 时需要同时指定 --ability-course-id")
    warnings: list[str] = []
    knowledge_graph = build_graph(course_id, graph_id if graph_id is not None else course_id, warnings)
    graphs = {"knowledge-graph.json": knowledge_graph}
    if ability_course_id is not None:
        if ability_graph_id is None:
            ability_graph_id = ability_course_id
        if ability_graph_id == knowledge_graph["graphId"]:
            raise ValueError("知识图谱和能力图谱必须使用不同的图谱 ID")
        graphs["ability-graph.json"] = build_graph(ability_course_id, ability_graph_id, warnings, ability=True)
        knowledge_graph["abilityGraphId"] = ability_graph_id
    if question_bank_id is not None:
        add_course_questions(knowledge_graph, question_bank_id, warnings)

    output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix=".course-delivery-", dir=output.parent) as workspace:
        staging = Path(workspace) / "delivery"
        staging.mkdir()
        add_video_clips(knowledge_graph, staging)
        for name, graph in graphs.items():
            (staging / name).write_text(
                json.dumps(graph, ensure_ascii=False, allow_nan=False, indent=2) + "\n", encoding="utf-8",
            )
        guide = f"# 《{knowledge_graph['graphName']}》交付字段说明\n\n{FIELD_GUIDE}"
        if warnings:
            guide += "\n## 源数据提示\n\n" + "\n".join(f"- {warning}" for warning in warnings) + "\n"
        (staging / "字段说明.md").write_text(guide, encoding="utf-8")
        if output.suffix.lower() == ".zip":
            archive_path = Path(workspace) / "delivery.zip"
            with ZipFile(archive_path, "w", compression=ZIP_DEFLATED) as archive:
                for file in sorted(path for path in staging.rglob("*") if path.is_file()):
                    compression = ZIP_STORED if file.suffix == ".mp4" else ZIP_DEFLATED
                    archive.write(file, file.relative_to(staging).as_posix(), compress_type=compression)
            os.link(archive_path, output)
        else:
            staging.rename(output)
    if warnings:
        print(f"有 {len(warnings)} 条源数据提示，详见包内字段说明。", file=sys.stderr)


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--course-id", required=True, help="知识图谱对应的 Studio 课程包 ID")
    parser.add_argument("--ability-course-id", help="选填，能力图谱对应的 Studio 课程包 ID")
    parser.add_argument("--question-bank-id", help="选填，题库对应的 Studio 课程包 ID")
    parser.add_argument("--graph-id", help="知识图谱的交付 ID，默认等于 --course-id")
    parser.add_argument("--ability-graph-id", help="能力图谱的交付 ID，默认等于 --ability-course-id")
    parser.add_argument("--output", required=True, type=Path, help="新建的交付目录或 .zip 文件")
    args = parser.parse_args(argv)
    try:
        export_delivery(
            args.output, args.course_id, graph_id=args.graph_id,
            ability_course_id=args.ability_course_id, ability_graph_id=args.ability_graph_id,
            question_bank_id=args.question_bank_id,
        )
    except (OSError, ValueError, KeyError, TypeError) as exc:
        parser.exit(1, f"导出失败：{exc}\n")
    print(f"交付路径：{args.output.absolute()}")


if __name__ == "__main__":
    main()
