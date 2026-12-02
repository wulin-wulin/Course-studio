"""Read native slide text, tables and speaker notes from a PowerPoint package."""

from __future__ import annotations

from copy import deepcopy
from dataclasses import dataclass, replace
from pathlib import Path, PurePosixPath
import posixpath
import re
import struct
from typing import TYPE_CHECKING, Any, Protocol
from xml.etree import ElementTree as ET
from zipfile import BadZipFile, ZipFile

from .markdown_parser import build_markdown_artifacts
from .pptx_structure import PPTX_PRO_MODEL
from .store import (
    PPTX_LEARNING_GOAL_MAX_CHARS,
    PPTX_PARSER_NAME,
    PPTX_PROCESSING_VERSION,
    PPTX_THROUGHLINE_MAX_CHARS,
    DocumentParseError,
    DocumentTooLargeError,
    DocumentUnsupportedMediaTypeError,
)

if TYPE_CHECKING:
    from .pptx_structure import PptxStructurePlan


_PRESENTATION = {
    "http://schemas.openxmlformats.org/presentationml/2006/main",
    "http://purl.oclc.org/ooxml/presentationml/main",
}
_DRAWING = {
    "http://schemas.openxmlformats.org/drawingml/2006/main",
    "http://purl.oclc.org/ooxml/drawingml/main",
}
_RELATIONSHIPS = {
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
    "http://purl.oclc.org/ooxml/officeDocument/relationships",
}
_PACKAGE_RELS = "{http://schemas.openxmlformats.org/package/2006/relationships}"
_CONTENT_TYPES = "{http://schemas.openxmlformats.org/package/2006/content-types}"
_SECTION_NAMESPACE = "{http://schemas.microsoft.com/office/powerpoint/2010/main}"
_MAIN_CONTENT_TYPE = "application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"
_PRESENTATION_PART = "ppt/presentation.xml"
_PRESENTATION_RELS = "ppt/_rels/presentation.xml.rels"
_MAX_DIRECTORY_BYTES = 8 * 1024 * 1024
_MAX_ARCHIVE_ENTRIES = 10000
_MAX_XML_BYTES = 4 * 1024 * 1024
_MAX_TOTAL_XML_BYTES = 32 * 1024 * 1024
_MAX_SLIDES = 600
_MAX_MARKDOWN_CHARACTERS = 1_500_000
_MAX_TITLE_CHARACTERS = 200
_LOW_TEXT_CHARACTERS = 20
_FRONT_MATTER = {"目录", "课程目录", "教学目录", "提纲", "contents", "table of contents", "小结", "本节小结", "谢谢"}
_CHAPTER_HEADING = re.compile(
    r"^第\s*(\d+|[一二三四五六七八九十百]+)\s*(章|讲|单元|篇|节)"
    r"(?:[\s.、:：\-—]+|(?=[\u3400-\u9fff]))(.+)$"
)
_POINT_HEADING = re.compile(r"^(\d+\.\d+)(?!\d|\.\d)(?:[.、:：\s\-—]+|(?=[\u3400-\u9fff]))(.+)$")
_CHAPTER_BANNER = re.compile(r"^《[^》]{2,180}》\s*第\s*(\d+|[一二三四五六七八九十百]+)\s*(章|讲|单元|篇|节)$")
_REFERENCE_TITLES = re.compile(r"^(?:提到|讲到|介绍了|讨论了|我们|所述|详见|参见|回顾|上一节|预告)")
_TEACHING_SIGNPOST = re.compile(
    r"^(?:主讲|讲者|授课人|上[讲节]|回顾|复盘|本[讲节](?:产出|小结|内容)|课程目标|"
    r"任务卡|课后|练习|预告|下一[讲步节]|输出\s*$|分拣练习|谢谢|目录|\d+\s*讲路线图)"
)
_CONTINUED = re.compile(r"\s*[(（]?(?:续|continued)[）)]?\s*$", re.IGNORECASE)
_SPACE = re.compile(r"\s+")
_EMPTY_NOTES = {
    "click to add notes",
    "click to edit master text styles",
    "单击此处添加备注",
    "单击添加备注",
    "点击添加备注",
    "单击此处编辑母版文本样式",
}


@dataclass(frozen=True)
class Slide:
    number: int
    title: str
    blocks: tuple[str, ...]
    hidden: bool
    text_length: int
    lecture: tuple[str, str] | None = None
    notes: tuple[str, ...] = ()


class ChapterPlanner(Protocol):
    def __call__(
        self, title: str, slides: tuple[Slide, ...], proposed_chapters: list[dict[str, Any]],
        *, preserve_chapters: bool,
    ) -> PptxStructurePlan: ...


def _namespace(tag: str) -> str:
    return tag[1:].partition("}")[0] if tag.startswith("{") else ""


def _read_directory_limits(path: Path) -> None:
    # ZipFile otherwise reads the entire central directory before exposing
    # any member sizes. Bound that allocation before opening the archive.
    with path.open("rb") as source:
        source.seek(max(0, path.stat().st_size - 65557))
        tail = source.read(65557)
    end = tail.rfind(b"PK\x05\x06")
    while end >= 0:
        if len(tail) - end >= 22:
            disk, central_disk, disk_entries, entries, size, _, comment = struct.unpack_from(
                "<4H2LH", tail, end + 4
            )
            if end + 22 + comment == len(tail):
                if disk or central_disk or disk_entries != entries:
                    raise DocumentParseError("PPTX 不支持分卷压缩包")
                if entries > _MAX_ARCHIVE_ENTRIES or size > _MAX_DIRECTORY_BYTES:
                    raise DocumentTooLargeError("PPTX 压缩目录超过解析上限")
                return
        end = tail.rfind(b"PK\x05\x06", 0, end)
    raise DocumentParseError("文件不是可读取的 PPTX 压缩包")


class Package:
    def __init__(self, archive: ZipFile):
        self.archive = archive
        self.members = {}
        self.bytes_read = 0
        self.notes_owners: dict[str, int] = {}
        members = archive.infolist()
        if len(members) > _MAX_ARCHIVE_ENTRIES:
            raise DocumentTooLargeError("PPTX 压缩目录超过解析上限")
        for member in members:
            name = member.filename
            if (
                not name
                or name.startswith("/")
                or "\\" in name
                or any(part in {".", ".."} for part in name.split("/"))
                or name in self.members
            ):
                raise DocumentParseError("PPTX 包包含不安全或重复的内部路径")
            self.members[name] = member

    def xml(self, part: str) -> ET.Element:
        member = self.members.get(part)
        if member is None or member.is_dir():
            raise DocumentParseError("PPTX 包缺少必需的演示文稿或幻灯片部件")
        if (
            member.file_size > _MAX_XML_BYTES
            or self.bytes_read + member.file_size > _MAX_TOTAL_XML_BYTES
        ):
            raise DocumentTooLargeError("PPTX 可读内容过大，请拆分幻灯片后重试")
        if member.flag_bits & 1:
            raise DocumentParseError("PPTX 包已加密，请另存为未加密的 .pptx")
        with self.archive.open(member) as source:
            data = source.read(_MAX_XML_BYTES + 1)
        if len(data) != member.file_size:
            raise DocumentParseError("PPTX 部件大小与压缩目录不一致")
        self.bytes_read += len(data)
        content = data.decode("utf-8-sig")
        if "\x00" in content or re.search(r"<!\s*(?:DOCTYPE|ENTITY)\b", content, re.IGNORECASE):
            raise DocumentParseError("PPTX 包包含不支持的 XML 声明")
        return ET.fromstring(content)

    def check_presentation_type(self) -> None:
        types = self.xml("[Content_Types].xml")
        if not any(
            item.get("PartName") == f"/{_PRESENTATION_PART}" and item.get("ContentType") == _MAIN_CONTENT_TYPE
            for item in types.findall(f"{_CONTENT_TYPES}Override")
        ):
            raise DocumentParseError("文件不是标准的 .pptx 演示文稿")


def validate_pptx_upload(path: Path) -> None:
    try:
        _read_directory_limits(path)
        with ZipFile(path) as archive:
            Package(archive).check_presentation_type()
    except DocumentTooLargeError:
        raise
    except DocumentParseError as exc:
        raise DocumentUnsupportedMediaTypeError(f"文件内容不是有效的 PPTX：{exc}") from exc
    except (BadZipFile, OSError, ValueError, RuntimeError, NotImplementedError, ET.ParseError) as exc:
        raise DocumentUnsupportedMediaTypeError("文件内容不是有效的 PPTX 或文件已损坏") from exc


def _clean(value: str) -> str:
    return _SPACE.sub(" ", "".join(ch for ch in value if ch >= " " or ch in "\t\n")).strip()


def _literal(value: str) -> str:
    # This is slide data. It cannot introduce new markdown headings, links,
    # images, or code fences into the normalized evidence.
    value = re.sub(r"([\\\[\]<>`*_])", r"\\\1", value)
    value = re.sub(r"^(\d+)([.)])(?=\s)", r"\1\\\2", value)
    return re.sub(r"^(#|[-+>](?=\s))", r"\\\1", value)


def _paragraphs(node: ET.Element, a: str) -> list[str]:
    result = []
    for paragraph in node.findall(f"{a}p"):
        parts = []
        for run in paragraph:
            if run.tag in {f"{a}r", f"{a}fld"}:
                parts.append(run.findtext(f"{a}t", default=""))
            elif run.tag == f"{a}br":
                parts.append(" ")
        text = _clean("".join(parts))
        if text:
            result.append(text)
    return result


def _table(table: ET.Element, a: str) -> tuple[str, int]:
    rows = [
        [" / ".join(_paragraphs(body, a)) if (body := cell.find(f"{a}txBody")) is not None else ""
         for cell in row.findall(f"{a}tc")]
        for row in table.findall(f"{a}tr")
    ]
    width = max(map(len, rows), default=0)
    length = sum(len(cell) for row in rows for cell in row)
    if not width or not length:
        return "", 0
    if width > 100 or len(rows) > 500:
        raise DocumentTooLargeError("PPTX 中的原生表格超过解析上限")
    lines = [
        "| " + " | ".join(_literal(cell).replace("|", "\\|") for cell in row + [""] * (width - len(row))) + " |"
        for row in rows
    ]
    lines.insert(1, "| " + " | ".join(["---"] * width) + " |")
    return "\n".join(lines), length


def _read_slide(root: ET.Element, number: int) -> Slide:
    namespace = _namespace(root.tag)
    p = f"{{{namespace}}}"
    if namespace not in _PRESENTATION or root.tag != f"{p}sld":
        raise DocumentParseError(f"第 {number} 页不是有效的 PPTX 幻灯片")
    hidden = root.get("show", "1").lower() in {"0", "false", "off"}
    if hidden:
        return Slide(number, "", (), True, 0)
    tree = root.find(f"{p}cSld/{p}spTree")
    if tree is None:
        return Slide(number, "", (), False, 0)
    title = ""
    fallback_title = ""
    blocks = []
    text_length = 0
    lecture = None
    markdown_size = 0

    def append_block(block: str) -> None:
        nonlocal markdown_size
        markdown_size += len(block) + 2
        if markdown_size > _MAX_MARKDOWN_CHARACTERS:
            raise DocumentTooLargeError(f"PPTX 第 {number} 页可读正文过长")
        blocks.append(block)

    def read_shapes(group: ET.Element, depth: int) -> None:
        nonlocal title, fallback_title, text_length, lecture
        if depth > 24:
            raise DocumentParseError(f"第 {number} 页形状嵌套过深")
        for shape in group:
            nonvisual_tag = {
                f"{p}sp": f"{p}nvSpPr",
                f"{p}grpSp": f"{p}nvGrpSpPr",
                f"{p}graphicFrame": f"{p}nvGraphicFramePr",
            }.get(shape.tag)
            if not nonvisual_tag:
                continue
            props = shape.find(f"{nonvisual_tag}/{p}cNvPr")
            if props is not None and props.get("hidden", "0").lower() in {"1", "true", "on"}:
                continue
            if shape.tag == f"{p}grpSp":
                read_shapes(shape, depth + 1)
                continue
            if shape.tag == f"{p}graphicFrame":
                for drawing in _DRAWING:
                    a = f"{{{drawing}}}"
                    table = shape.find(f"{a}graphic/{a}graphicData/{a}tbl")
                    if table is not None:
                        block, amount = _table(table, a)
                        if block:
                            append_block(block)
                            text_length += amount
                continue
            placeholder = shape.find(f"{nonvisual_tag}/{p}nvPr/{p}ph")
            kind = placeholder.get("type", "") if placeholder is not None else ""
            body = shape.find(f"{p}txBody")
            if body is None:
                continue
            lines = next((lines for drawing in _DRAWING if (lines := _paragraphs(body, f"{{{drawing}}}"))), [])
            if not lines:
                continue
            if len(lines) == 1 and (banner := _CHAPTER_BANNER.fullmatch(lines[0])):
                lecture = (banner[1], banner[2])
                continue
            if kind in {"dt", "ftr", "hdr", "sldNum"}:
                continue
            if kind in {"title", "ctrTitle"} and not title:
                title = " ".join(lines)[:_MAX_TITLE_CHARACTERS]
                continue
            if not fallback_title and len(lines) == 1 and len(lines[0]) <= 90:
                fallback_title = lines[0]
            for line in lines:
                append_block(_literal(line))
            text_length += sum(map(len, lines))

    read_shapes(tree, 0)
    return Slide(number, title or fallback_title, tuple(blocks), False, text_length, lecture)


def _notes_relationships(
    package: Package, source_part: str, relationship_kind: str, label: str,
) -> list[str]:
    source_path = PurePosixPath(source_part)
    rels_part = str(source_path.parent / "_rels" / f"{source_path.name}.rels")
    if rels_part not in package.members:
        return []
    relationships = package.xml(rels_part)
    types = {f"{root}/{relationship_kind}" for root in _RELATIONSHIPS}
    parts = []
    for relation in relationships.findall(f"{_PACKAGE_RELS}Relationship"):
        if relation.get("Type") not in types:
            continue
        target = relation.get("Target", "")
        if (
            relation.get("TargetMode", "Internal") != "Internal"
            or not target or target.startswith("//")
            or any(char in target for char in "\\:?#%")
        ):
            raise DocumentParseError(f"{label}指向不受支持的路径")
        # OPC relationships between slides and notes often use ../.
        # Normalize once and keep the resolved part inside the ZIP.
        resolved = target[1:] if target.startswith("/") else str(source_path.parent / target)
        part = posixpath.normpath(resolved)
        if part in {".", ".."} or part.startswith(("../", "/")):
            raise DocumentParseError(f"{label}超出演示文稿")
        parts.append(part)
    return parts


def _read_notes(package: Package, slide_part: str, number: int, *, hidden: bool) -> tuple[str, ...]:
    label = f"PPTX 第 {number} 页的讲稿备注关系"
    parts = _notes_relationships(package, slide_part, "notesSlide", label)
    if not parts:
        return ()
    if len(parts) != 1:
        raise DocumentParseError(f"{label}包含重复项")
    part = parts[0]
    previous_owner = package.notes_owners.setdefault(part, number)
    if previous_owner != number:
        raise DocumentParseError(f"{label}与第 {previous_owner} 页指向同一个讲稿备注部件")
    if hidden:
        return ()
    owners = _notes_relationships(package, part, "slide", f"{label}的逆向引用")
    if owners and owners != [slide_part]:
        raise DocumentParseError(f"{label}的逆向引用与原幻灯片不一致")
    root = package.xml(part)
    namespace = _namespace(root.tag)
    p = f"{{{namespace}}}"
    if namespace not in _PRESENTATION or root.tag != f"{p}notes":
        raise DocumentParseError(f"PPTX 第 {number} 页的讲稿备注部件无效")

    notes = []
    for shape in root.findall(f"{p}cSld/{p}spTree/{p}sp"):
        placeholder = shape.find(f"{p}nvSpPr/{p}nvPr/{p}ph")
        if placeholder is None or placeholder.get("type") != "body":
            continue
        properties = shape.find(f"{p}nvSpPr/{p}cNvPr")
        if properties is not None and properties.get("hidden", "0").lower() in {"1", "true", "on"}:
            continue
        body = shape.find(f"{p}txBody")
        if body is None:
            continue
        for drawing in _DRAWING:
            paragraphs = _paragraphs(body, f"{{{drawing}}}")
            if paragraphs:
                notes.extend(_literal(line) for line in paragraphs if line.casefold() not in _EMPTY_NOTES)
                break
    return tuple(notes)


def _slide_parts(package: Package) -> tuple[list[tuple[str, str]], list[tuple[str, str]]]:
    presentation = package.xml(_PRESENTATION_PART)
    namespace = _namespace(presentation.tag)
    p = f"{{{namespace}}}"
    if namespace not in _PRESENTATION or presentation.tag != f"{p}presentation":
        raise DocumentParseError("PPTX 演示文稿结构无效")
    relations = package.xml(_PRESENTATION_RELS)
    slide_relations = {}
    for item in relations.findall(f"{_PACKAGE_RELS}Relationship"):
        if item.get("Type") not in {f"{root}/slide" for root in _RELATIONSHIPS}:
            continue
        relation_id = item.get("Id", "")
        if not relation_id or relation_id in slide_relations:
            raise DocumentParseError("PPTX 幻灯片关系重复或无效")
        target = item.get("Target", "")
        path = PurePosixPath(target)
        if (
            item.get("TargetMode", "Internal") != "Internal"
            or not target
            or any(char in target for char in "\\:?#%")
            or ".." in path.parts
        ):
            raise DocumentParseError("PPTX 幻灯片关系指向不受支持的外部或内部路径")
        part = posixpath.normpath(target.lstrip("/") if path.is_absolute() else f"ppt/{target}")
        slide_relations[relation_id] = part

    parts = []
    ids = set()
    used_slides = set()
    for slide_id in presentation.findall(f"{p}sldIdLst/{p}sldId"):
        relation = next((slide_id.get(f"{{{uri}}}id") for uri in sorted(_RELATIONSHIPS)
                         if slide_id.get(f"{{{uri}}}id")), None)
        identifier = slide_id.get("id", "")
        part = slide_relations.get(relation, "")
        if not identifier or identifier in ids or not part or part in used_slides:
            raise DocumentParseError("PPTX 幻灯片索引缺少有效关系或包含重复项")
        ids.add(identifier)
        used_slides.add(part)
        parts.append((identifier, part))
    if not parts:
        raise DocumentParseError("PPTX 不包含幻灯片")
    if len(parts) > _MAX_SLIDES:
        raise DocumentTooLargeError(f"PPTX 幻灯片数量超过上限（最多 {_MAX_SLIDES} 页）")
    sections = []
    s = _SECTION_NAMESPACE
    for part in presentation.iter(f"{s}section"):
        first_id = part.find(f"{s}sldIdLst/{s}sldId")
        if first_id is not None and (name := _clean(part.get("name", ""))):
            sections.append((first_id.get("id", ""), name[:_MAX_TITLE_CHARACTERS]))
    return parts, sections


def _visible(slides: list[Slide]) -> list[Slide]:
    return [slide for slide in slides if not slide.hidden and (slide.title or slide.blocks or slide.notes)]


def _auto_chapters(
    slides: list[Slide], section_starts: list[tuple[int, str]], title: str
) -> tuple[list[dict[str, Any]], list[str]]:
    if len(section_starts) > 1:
        chapters = [{"title": name, "start_slide": page} for page, name in section_starts]
    else:
        anchors = []
        seen = set()
        for slide in _visible(slides):
            match = _CHAPTER_HEADING.fullmatch(slide.title)
            if match and not _REFERENCE_TITLES.match(match[3]):
                identity, name = (match[1], match[2]), match[3]
            elif slide.lecture and slide.title and not _TEACHING_SIGNPOST.match(slide.title):
                identity, name = slide.lecture, slide.title
            else:
                continue
            if identity not in seen:
                anchors.append((slide.number, identity[1], name))
                seen.add(identity)
        primary = [anchor for anchor in anchors if anchor[1] != "节"]
        chapters = [{"title": name, "start_slide": page} for page, _, name in primary or anchors]
        if not chapters and section_starts:
            page, name = section_starts[0]
            chapters = [{"title": name, "start_slide": page}]
    if not chapters:
        return [{"title": title, "start_slide": 1}], ["未识别到明确分节，已按幻灯片顺序建立一个章节，请核对。"]
    chapters[0]["start_slide"] = 1
    ends = [chapter["start_slide"] for chapter in chapters[1:]] + [len(slides) + 1]
    readable = [
        chapter for chapter, end in zip(chapters, ends, strict=True)
        if _visible(slides[chapter["start_slide"] - 1:end - 1])
    ]
    if len(readable) == len(chapters):
        return chapters, []
    readable[0]["start_slide"] = 1
    return readable, ["已合并没有可读文字的分节，请核对这些页面是否需要补充图像内容。"]


def _auto_points(slides: list[Slide], chapter: dict[str, Any]) -> tuple[list[dict[str, Any]], bool]:
    numbered = []
    titles = []
    seen_numbers = set()
    seen_titles = set()
    chapter_match = _CHAPTER_HEADING.fullmatch(chapter["title"])
    chapter_title = chapter_match[3] if chapter_match else chapter["title"]
    comparable_title = _SPACE.sub("", chapter_title).rstrip("？?。")
    for slide in _visible(slides):
        if not slide.title or slide.title.lower() in _FRONT_MATTER:
            continue
        match = _POINT_HEADING.fullmatch(slide.title)
        if match and match[1] not in seen_numbers and not _REFERENCE_TITLES.match(match[2]):
            numbered.append({"title": match[2], "start_slide": slide.number})
            seen_numbers.add(match[1])
            continue
        name = _CONTINUED.sub("", slide.title).strip()
        if (
            slide.text_length >= _LOW_TEXT_CHARACTERS and len(name) >= 4 and name not in seen_titles
            and _SPACE.sub("", name).rstrip("？?。") != comparable_title
            and not _TEACHING_SIGNPOST.match(name)
            and not _CHAPTER_HEADING.fullmatch(name) and not _POINT_HEADING.fullmatch(name)
        ):
            titles.append((slide, name))
            seen_titles.add(name)
    if numbered:
        return numbered, False
    if not titles:
        return [{"title": chapter_title, "start_slide": chapter["start_slide"]}], True

    # An unnumbered deck is usually organized by slide-sized fragments.
    # Sample meaningful titles at roughly five-page intervals rather than
    # turning every example, duplicate heading, or recap into a course node.
    count = max(1, (len(slides) + 2) // 5)
    points = []
    for group in range(count):
        start = slides[len(slides) * group // count].number
        end = slides[len(slides) * (group + 1) // count - 1].number
        candidates = [(slide, title) for slide, title in titles if start <= slide.number <= end]
        if candidates:
            midpoint = (start + end) / 2
            slide, title = max(
                candidates,
                key=lambda item: (
                    not item[1].endswith(("？", "?")),
                    not re.search(r"[（(][一二三四五六七八九十]+[）)]$", item[1]),
                    -abs(item[0].number - midpoint),
                    min(item[0].text_length, 300),
                ),
            )
            points.append({"title": title, "start_slide": slide.number})
    return points, True


def _with_points(slides: list[Slide], chapters: list[dict[str, Any]]) -> tuple[list[dict[str, Any]], bool]:
    starts = [chapter["start_slide"] for chapter in chapters]
    if not starts or starts[0] != 1 or starts != sorted(set(starts)) or starts[-1] > len(slides):
        raise DocumentParseError("首章必须从第 1 页开始，章节页码须严格递增且在幻灯片范围内")
    result = []
    inferred = False
    for chapter, end in zip(chapters, starts[1:] + [len(slides) + 1], strict=True):
        start = chapter["start_slide"]
        points = chapter.get("points")
        if not points:
            points, chapter_inferred = _auto_points(slides[start - 1:end - 1], chapter)
            inferred = inferred or chapter_inferred
        points_starts = [point["start_slide"] for point in points]
        if points_starts[0] < start or points_starts != sorted(set(points_starts)) or points_starts[-1] >= end:
            raise DocumentParseError(f"章节“{chapter['title']}”的知识点起始页须在本章内严格递增")
        for index, point_end in enumerate(points_starts[1:] + [end]):
            point_start = start if index == 0 else points_starts[index]
            if not _visible(slides[point_start - 1:point_end - 1]):
                raise DocumentParseError(f"知识点“{points[index]['title']}”对应的幻灯片范围没有可读文本")
        result.append({**chapter, "points": points})
    return result, inferred


def _markdown(
    title: str, slides: list[Slide], chapters: list[dict[str, Any]]
) -> tuple[str, dict[int, int]]:
    lines = []
    pages = {}

    def heading(level: int, name: str, page: int | None = None) -> None:
        if page is not None:
            pages[len(lines) + 1] = page
        lines.extend([f"{'#' * level} {name}", ""])

    heading(1, title)
    by_chapter = {chapter["start_slide"]: (i, chapter) for i, chapter in enumerate(chapters, 1)}
    by_point = {
        point["start_slide"]: (i, j, point)
        for i, chapter in enumerate(chapters, 1)
        for j, point in enumerate(chapter["points"], 1)
    }
    for slide in slides:
        if slide.number in by_chapter:
            number, chapter = by_chapter[slide.number]
            heading(2, f"{number}. {chapter['title']}", slide.number)
        if slide.number in by_point:
            chapter_number, number, point = by_point[slide.number]
            heading(3, f"{chapter_number}.{number} {point['title']}", slide.number)
        if not slide.hidden and (slide.title or slide.blocks or slide.notes):
            label = f"幻灯片 {slide.number}"
            if slide.title:
                label += f" · {slide.title}"
            heading(4, label, slide.number)
            for block in slide.blocks:
                lines.extend(block.splitlines())
                lines.append("")
            if slide.notes:
                heading(5, "讲稿备注", slide.number)
                for paragraph in slide.notes:
                    lines.extend([paragraph, ""])
    markdown = "\n".join(lines).rstrip() + "\n"
    if len(markdown) > _MAX_MARKDOWN_CHARACTERS:
        raise DocumentTooLargeError("PPTX 提取后的正文过长，请拆分幻灯片后重试")
    return markdown, pages


def _normalize_chapters(chapters: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return [
        {**chapter, "title": _clean(chapter["title"]),
         "points": [{**point, "title": _clean(point["title"])} for point in chapter.get("points", [])]}
        for chapter in chapters
    ]


def _attach_learning_goals(outline: dict[str, Any], chapters: list[dict[str, Any]]) -> None:
    def copy_goal(source: dict[str, Any], target: dict[str, Any]) -> None:
        if source["start_slide"] != target["page"]:
            raise DocumentParseError("PPTX 学习目标与已解析的页码不一致")
        goal = source.get("learning_goal")
        if isinstance(goal, str) and (cleaned := _clean(goal)):
            target["learning_goal"] = cleaned[:PPTX_LEARNING_GOAL_MAX_CHARS]

    for source_chapter, target_chapter in zip(chapters, outline["chapters"], strict=True):
        copy_goal(source_chapter, target_chapter)
        for source_point, target_point in zip(source_chapter["points"], target_chapter["points"], strict=True):
            copy_goal(source_point, target_point)


def parse_pptx_document(
    path: Path, *, document_id: str, filename: str, sha256: str,
    scan_pages: int, executable: str, timeout_seconds: float,
    chapters: list[dict[str, Any]] | None = None,
    course_goal: str | None = None,
    throughline: str | None = None,
    chapter_planner: ChapterPlanner | None = None,
) -> dict[str, Any]:
    del scan_pages, executable, timeout_seconds
    try:
        _read_directory_limits(path)
        with ZipFile(path) as archive:
            package = Package(archive)
            package.check_presentation_type()
            parts, sections = _slide_parts(package)
            slides = []
            markdown_size = 0
            for i, (_, part) in enumerate(parts, 1):
                slide = _read_slide(package.xml(part), i)
                slide = replace(slide, notes=_read_notes(package, part, i, hidden=slide.hidden))
                markdown_size += sum(len(block) + 2 for block in (*slide.blocks, *slide.notes))
                if markdown_size > _MAX_MARKDOWN_CHARACTERS:
                    raise DocumentTooLargeError("PPTX 提取后的正文过长，请拆分幻灯片后重试")
                slides.append(slide)
    except (BadZipFile, OSError, ValueError, RuntimeError, NotImplementedError, ET.ParseError) as exc:
        if isinstance(exc, (DocumentParseError, DocumentTooLargeError)):
            raise
        raise DocumentParseError("无法读取 PPTX 演示文稿或幻灯片内容") from exc
    if not any(slide.blocks or slide.notes for slide in slides):
        raise DocumentParseError("PPTX 没有可提取的可见正文或讲稿备注，请先 OCR 或使用支持 OCR 的 PDF 导入")
    title = _clean(Path(filename).stem)[:_MAX_TITLE_CHARACTERS] or "演示文稿"
    slide_by_id = {identifier: i for i, (identifier, _) in enumerate(parts, 1)}
    section_starts = sorted({slide_by_id[key]: name for key, name in sections if key in slide_by_id}.items())
    selected, warnings = (chapters, []) if chapters is not None else _auto_chapters(slides, section_starts, title)
    preserve_chapters = (
        len(section_starts) >= 2
        and len(section_starts) == len(selected)
        and len({name for _, name in section_starts}) == len(section_starts)
    )
    selected, inferred = _with_points(slides, _normalize_chapters(selected))
    learning_chapters = selected
    model = None
    strategy = "manual" if chapters is not None else "rules"
    if chapters is None and chapter_planner is not None:
        plan = chapter_planner(title, tuple(slides), deepcopy(selected), preserve_chapters=preserve_chapters)
        if plan.model:
            warnings = list(plan.warnings)
            selected, inferred = _with_points(slides, _normalize_chapters(plan.chapters))
            learning_chapters = plan.details["chapters"] if plan.details else selected
            model = plan.model
            strategy = "pro" if model == PPTX_PRO_MODEL else "flash"
            if plan.details:
                course_goal = course_goal or plan.details.get("course_goal")
                throughline = throughline or plan.details.get("throughline")
        else:
            warnings.extend(plan.warnings)
    markdown, pages = _markdown(title, slides, selected)
    outline, material = build_markdown_artifacts(
        markdown, document_id=document_id, filename=filename, sha256=sha256,
        parser_name=PPTX_PARSER_NAME, heading_pages=pages, page_count=len(slides),
    )
    _attach_learning_goals(outline, learning_chapters)
    hidden = [slide.number for slide in slides if slide.hidden]
    low_text = [slide.number for slide in slides if not slide.hidden and slide.text_length < _LOW_TEXT_CHARACTERS]
    note_count = sum(bool(slide.notes) for slide in slides)
    if inferred:
        warnings.append("部分章节没有编号小节，已按可读标题和页序提议知识点，请核对范围。")
    if hidden:
        warnings.append("已跳过隐藏幻灯片，页码保留原 PPTX 顺序。")
    if low_text:
        warnings.append(
            "部分幻灯片页面本身可提取文字较少（不计讲稿备注），请核对图示或截图中的信息是否需要补充。"
            if note_count else "部分幻灯片可提取文字较少，请核对图示或截图中的信息是否需要补充。"
        )
    preview = {
        "slide_count": len(slides), "hidden_slides": hidden,
        "low_text_slides": low_text, "warnings": warnings,
        "processing_version": PPTX_PROCESSING_VERSION,
        "notes_slide_count": note_count,
        "structure_strategy": strategy,
    }
    if model:
        preview["structure_model"] = model
    if isinstance(course_goal, str) and (cleaned_goal := _clean(course_goal)):
        preview["course_goal"] = cleaned_goal[:PPTX_LEARNING_GOAL_MAX_CHARS]
    if isinstance(throughline, str) and (cleaned_throughline := _clean(throughline)):
        preview["throughline"] = cleaned_throughline[:PPTX_THROUGHLINE_MAX_CHARS]
    return {
        "outline": outline, "material": material, "markdown": markdown,
        "pptx_preview": preview,
    }
