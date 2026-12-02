from copy import deepcopy
import hashlib
from io import BytesIO
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
from xml.sax.saxutils import escape
from zipfile import ZIP_DEFLATED, ZipFile

from fastapi import FastAPI
from fastapi.testclient import TestClient

from src.api.documents import router
from src.services.documents import DocumentStore, bind_textbook_workspace
from src.services.documents.binding import TextbookBindingError
from src.services.documents.pptx_parser import parse_pptx_document
from src.services.documents.pptx_structure import PptxStructurePlan
from src.services.documents.store import PPTX_MEDIA_TYPE, PPTX_PARSER_NAME, PPTX_PROCESSING_VERSION


P = "http://schemas.openxmlformats.org/presentationml/2006/main"
A = "http://schemas.openxmlformats.org/drawingml/2006/main"
R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
R_PACKAGE = "http://schemas.openxmlformats.org/package/2006/relationships"
CT = "http://schemas.openxmlformats.org/package/2006/content-types"


def shape(text: str, *, title: bool = False) -> str:
    placeholder = '<p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>' if title else ""
    return f"<p:sp>{placeholder}<p:txBody><a:p><a:r><a:t>{escape(text)}</a:t></a:r></a:p></p:txBody></p:sp>"


def slide(title: str, body: str = "", *, hidden: bool = False, table: bool = False) -> str:
    body_shape = shape(body) if body else ""
    native_table = """
        <p:graphicFrame><a:graphic><a:graphicData><a:tbl>
          <a:tr><a:tc><a:txBody><a:p><a:r><a:t>列一</a:t></a:r></a:p></a:txBody></a:tc>
                <a:tc><a:txBody><a:p><a:r><a:t>列二</a:t></a:r></a:p></a:txBody></a:tc></a:tr>
          <a:tr><a:tc><a:txBody><a:p><a:r><a:t>文本合一</a:t></a:r></a:p></a:txBody></a:tc>
                <a:tc><a:txBody><a:p><a:r><a:t>原生表格</a:t></a:r></a:p></a:txBody></a:tc></a:tr>
        </a:tbl></a:graphicData></a:graphic></p:graphicFrame>
        """ if table else ""
    return (
        f'<p:sld xmlns:p="{P}" xmlns:a="{A}" show="{0 if hidden else 1}"><p:cSld><p:spTree>'
        f"{shape(title, title=True) if title else ''}{body_shape}{native_table}"
        "</p:spTree></p:cSld></p:sld>"
    )


def deck(slides: list[str], *, external: bool = False, notes: dict[int, str] | None = None) -> bytes:
    buffer = BytesIO()
    with ZipFile(buffer, "w", compression=ZIP_DEFLATED) as archive:
        archive.writestr(
            "[Content_Types].xml",
            f'<Types xmlns="{CT}"><Override PartName="/ppt/presentation.xml" '
            f'ContentType="{PPTX_MEDIA_TYPE}.main+xml"/></Types>',
        )
        slide_ids = "".join(f'<p:sldId id="{256 + index}" r:id="rId{index}"/>' for index in range(len(slides)))
        archive.writestr(
            "ppt/presentation.xml",
            f'<p:presentation xmlns:p="{P}" xmlns:r="{R}"><p:sldIdLst>{slide_ids}</p:sldIdLst></p:presentation>',
        )
        relationships = []
        for index, content in enumerate(slides):
            # Reverse ZIP part names so relying on file order or name is wrong.
            slide_name = f"slide{9 - index}.xml"
            part = f"ppt/slides/{slide_name}"
            archive.writestr(part, content)
            suffix = ' Target="https://example.invalid/slide.xml" TargetMode="External"' if external and index == 0 else f' Target="/{part}"'
            relationships.append(f'<Relationship Id="rId{index}" Type="{R}/slide"{suffix}/>')
            if notes and index + 1 in notes:
                note_name = f"notesSlide{index + 1}.xml"
                archive.writestr(
                    f"ppt/slides/_rels/{slide_name}.rels",
                    f'<Relationships xmlns="{R_PACKAGE}"><Relationship Id="rIdNotes" '
                    f'Type="{R}/notesSlide" Target="../notesSlides/{note_name}"/></Relationships>',
                )
                archive.writestr(
                    f"ppt/notesSlides/{note_name}",
                    f'<p:notes xmlns:p="{P}" xmlns:a="{A}"><p:cSld><p:spTree><p:sp>'
                    '<p:nvSpPr><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr>'
                    f'<p:txBody><a:p><a:r><a:t>{escape(notes[index + 1])}</a:t></a:r></a:p></p:txBody>'
                    '</p:sp></p:spTree></p:cSld></p:notes>',
                )
        archive.writestr(
            "ppt/_rels/presentation.xml.rels",
            f'<Relationships xmlns="{R_PACKAGE}">{"".join(relationships)}</Relationships>',
        )
    return buffer.getvalue()


class PptxDocumentTests(unittest.TestCase):
    def setUp(self):
        temporary = TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.store = DocumentStore(self.root / "library")
        app = FastAPI()
        app.include_router(router, prefix="/api/documents")
        self.client = TestClient(app)
        patcher = patch("src.api.documents.get_document_store", return_value=self.store)
        patcher.start()
        self.addCleanup(patcher.stop)
        planner_patch = patch.object(self.store, "_plan_pptx_chapters", side_effect=self.rule_plan)
        self.planner = planner_patch.start()
        self.addCleanup(planner_patch.stop)

    @staticmethod
    def rule_plan(_title, _slides, chapters, *, preserve_chapters):
        return PptxStructurePlan(chapters=deepcopy(chapters), details=None, warnings=["规则纲要供编辑"])

    @staticmethod
    def flash_plan(_title, _slides, chapters, *, preserve_chapters):
        planned = deepcopy(chapters)
        details = deepcopy(chapters)
        for order, chapter in enumerate(details, 1):
            chapter["learning_goal"] = f"完成第 {order} 讲的操作检查"
            for point_order, point in enumerate(chapter["points"], 1):
                point["learning_goal"] = f"检验 {order}.{point_order} 的交付结果"
        return PptxStructurePlan(
            chapters=planned,
            details={
                "course_goal": "能设计并核验课件中的操作流程",
                "throughline": "先定义合格交付物，再用核对表发现和修正错误。",
                "chapters": details,
            },
            warnings=[],
            model="deepseek-v4-flash",
        )

    def upload(self, content: bytes, *, name: str = "课程课件.pptx"):
        return self.client.post(
            "/api/documents", files={"file": (name, content, "application/octet-stream")},
        )

    def sample(self, *, notes=None):
        return deck([
            slide("课程封面"),
            slide("第1讲 基本方法", "第2讲只是这段正文中的一个引用。"),
            slide("1.1 操作要点", "原始第3页内容。", table=True),
            slide("隐藏数据", "该内容必须不可见。", hidden=True),
            slide("第2讲项目实践", "后续课程练习材料。"),
            slide("2.1 检查和验证", "原始第6页内容。"),
        ], notes=notes)

    def test_upload_parse_follows_relationship_order_and_preserves_source_pages(self):
        content = self.sample()
        uploaded = self.upload(content)
        self.assertEqual(uploaded.status_code, 201, uploaded.text)
        self.assertEqual(uploaded.json()["content_type"], PPTX_MEDIA_TYPE)
        doc_id = uploaded.json()["id"]
        self.assertEqual(self.upload(content).json()["id"], doc_id)
        base = f"/api/documents/{doc_id}"
        self.assertEqual(self.client.get(f"{base}/pptx-preview").status_code, 409)
        parsed = self.client.post(f"{base}/parse")
        self.assertEqual(parsed.status_code, 200, parsed.text)
        self.assertEqual(parsed.json()["document"]["parser"], "pptx-import")
        outline = parsed.json()["outline"]
        self.assertEqual([(chapter["title"], chapter["page"]) for chapter in outline["chapters"]],
                         [("基本方法", 1), ("项目实践", 5)])
        self.assertEqual([chapter["points"][0]["page"] for chapter in outline["chapters"]], [3, 6])
        material = self.client.get(f"{base}/material").json()
        self.assertEqual(material["source"]["sha256"], uploaded.json()["sha256"])
        self.assertEqual(material["source"]["format"], "markdown")
        self.assertIn(3, {section["page"] for section in material["sections"] if section["title"].startswith("幻灯片")})
        self.assertIn(3, {chunk["page"] for chunk in material["chunks"]})
        self.assertEqual(self.client.get(f"{base}/outline").json(), outline)
        markdown = self.client.get(f"{base}/markdown").text
        self.assertIn("| 文本合一 | 原生表格 |", markdown)
        self.assertNotIn("该内容必须不可见", markdown)
        self.assertLess(markdown.index("原始第3页内容"), markdown.index("原始第6页内容"))
        preview = self.client.get(f"{base}/pptx-preview").json()
        self.assertEqual(preview["slide_count"], 6)
        self.assertEqual(preview["hidden_slides"], [4])
        self.assertIn(1, preview["low_text_slides"])
        self.assertEqual(self.client.post(f"{base}/parse").json(), parsed.json())
        self.planner.assert_called_once()

    def test_corrected_version_does_not_mutate_existing_outline_or_binding(self):
        doc_id = self.upload(self.sample()).json()["id"]
        base = f"/api/documents/{doc_id}"
        self.client.post(f"{base}/parse").raise_for_status()
        original = self.client.get(f"{base}/outline").json()
        session = self.root / "session"
        session.mkdir()
        with patch("src.services.documents.binding.get_document_store", return_value=self.store):
            before = bind_textbook_workspace(session, document_id=doc_id)
            request = {
                "chapters": [
                    {"title": "C#", "start_slide": 1,
                     "points": [{"title": "F#", "start_slide": 2}]},
                    {"title": "项目延伸", "start_slide": 5},
                ],
            }
            response = self.client.post(f"{base}/parse", json=request)
            self.assertEqual(response.status_code, 200, response.text)
            edited = response.json()
            updated_id = edited["document"]["id"]
            self.assertNotEqual(updated_id, doc_id)
            first_chapter = edited["outline"]["chapters"][0]
            self.assertEqual(first_chapter["title"], "C#")
            self.assertEqual(first_chapter["points"][0]["title"], "F#")
            self.assertEqual(first_chapter["points"][0]["page"], 2)
            self.assertEqual(self.client.post(f"{base}/parse", json=request).json(), edited)
            self.assertEqual(self.client.get(f"/api/documents/{updated_id}/pptx-preview").json()["slide_count"], 6)
            self.assertEqual(self.client.post(f"/api/documents/{updated_id}/parse").json(), edited)
            self.assertEqual(self.client.get(f"{base}/outline").json(), original)
            self.assertEqual(bind_textbook_workspace(session, document_id=doc_id), before)
            snapshot = (session / before.input_markdown_path).read_text(encoding="utf-8")
            self.assertIn("1.1 操作要点", snapshot)
            self.assertEqual(self.client.post(
                f"{base}/parse", json={"chapters": [{"title": "坏边界", "start_slide": 2}]},
            ).status_code, 422)
            self.assertEqual(self.client.get(f"{base}/outline").json(), original)

    def test_rejects_wrong_format_external_slides_and_image_only_deck(self):
        self.assertEqual(self.upload(b"%PDF-1.7").status_code, 415)
        self.assertEqual(self.upload(self.sample(), name="旧课件.ppt").status_code, 415)
        content = deck([slide("范围内正文", "不能跟随外部关系。")], external=True)
        external_id = self.upload(content).json()["id"]
        response = self.client.post(f"/api/documents/{external_id}/parse")
        self.assertEqual(response.status_code, 422, response.text)
        self.assertIn("外部", response.json()["detail"])
        image_id = self.upload(deck([slide(""), slide("只有封面标题")])).json()["id"]
        response = self.client.post(f"/api/documents/{image_id}/parse")
        self.assertEqual(response.status_code, 422, response.text)
        self.assertIn("OCR", response.json()["detail"])
        self.planner.assert_not_called()

    def test_size_limits_return_413_and_unnumbered_deck_gets_grouped_points(self):
        content = deck([
            slide(f"教学主题 {index}", f"用于检验不把每一张幻灯片都当作一个独立知识点。这是第 {index} 页材料。")
            for index in range(1, 16)
        ])
        with patch.object(self.store, "max_upload_bytes", len(content) - 1):
            self.assertEqual(self.upload(content).status_code, 413)
        doc_id = self.upload(content).json()["id"]
        base = f"/api/documents/{doc_id}"
        with patch("src.services.documents.pptx_parser._MAX_TOTAL_XML_BYTES", 2000):
            failed = self.client.post(f"{base}/parse")
        self.assertEqual(failed.status_code, 413, failed.text)
        success = self.client.post(f"{base}/parse")
        self.assertEqual(success.status_code, 200, success.text)
        chapters = success.json()["outline"]["chapters"]
        self.assertEqual(len(chapters), 1)
        self.assertEqual(len(chapters[0]["points"]), 3)
        pages = [point["page"] for point in chapters[0]["points"]]
        self.assertEqual(pages, sorted(set(pages)))
        markdown = self.client.get(f"{base}/markdown").text
        self.assertEqual(markdown.count("#### 幻灯片"), 15)

    def test_first_flash_parse_exposes_goals_and_notes_and_manual_revision_keeps_them(self):
        self.planner.side_effect = self.flash_plan
        doc_id = self.upload(self.sample(notes={3: "将研修成果逐条对应到验收表。"})).json()["id"]
        base = f"/api/documents/{doc_id}"
        response = self.client.post(f"{base}/parse")
        self.assertEqual(response.status_code, 200, response.text)
        original = response.json()
        self.assertEqual(original["document"]["id"], doc_id)
        original_chapter = original["outline"]["chapters"][0]
        self.assertEqual(original_chapter["learning_goal"], "完成第 1 讲的操作检查")
        self.assertEqual(original_chapter["points"][0]["learning_goal"], "检验 1.1 的交付结果")
        preview = self.client.get(f"{base}/pptx-preview").json()
        self.assertEqual(preview["processing_version"], PPTX_PROCESSING_VERSION)
        self.assertEqual(preview["notes_slide_count"], 1)
        self.assertEqual(preview["structure_strategy"], "flash")
        self.assertEqual(preview["structure_model"], "deepseek-v4-flash")
        self.assertEqual(preview["course_goal"], "能设计并核验课件中的操作流程")
        self.assertEqual(preview["throughline"], "先定义合格交付物，再用核对表发现和修正错误。")
        self.assertIn("将研修成果逐条对应到验收表。", self.client.get(f"{base}/markdown").text)
        self.assertEqual(self.planner.call_args.args[1][2].notes, ("将研修成果逐条对应到验收表。",))

        request = {"chapters": [
            {"title": "手工确认后的方法", "start_slide": 1, "learning_goal": original_chapter["learning_goal"],
             "points": [{"title": "复核后的操作", "start_slide": 3,
                         "learning_goal": original_chapter["points"][0]["learning_goal"]}]},
            {"title": "项目实践", "start_slide": 5, "learning_goal": "核验项目结果"},
        ]}
        edited_response = self.client.post(f"{base}/parse", json=request)
        self.assertEqual(edited_response.status_code, 200, edited_response.text)
        edited = edited_response.json()
        edited_id = edited["document"]["id"]
        self.assertNotEqual(edited_id, doc_id)
        chapter = edited["outline"]["chapters"][0]
        self.assertEqual((chapter["title"], chapter["learning_goal"]),
                         ("手工确认后的方法", original_chapter["learning_goal"]))
        self.assertEqual(chapter["points"][0]["learning_goal"], original_chapter["points"][0]["learning_goal"])
        edited_preview = self.client.get(f"/api/documents/{edited_id}/pptx-preview").json()
        self.assertEqual(edited_preview["structure_strategy"], "manual")
        self.assertEqual(edited_preview["notes_slide_count"], 1)
        self.assertEqual(edited_preview["course_goal"], preview["course_goal"])
        self.assertEqual(edited_preview["throughline"], preview["throughline"])
        self.assertEqual(self.client.get(f"{base}/outline").json(), original["outline"])
        self.assertEqual(self.client.get(f"{base}/pptx-preview").json(), preview)
        self.planner.assert_called_once()

    def test_flash_preview_drops_obsolete_rule_warnings(self):
        def plan_unnumbered(title, slides, rules, *, preserve_chapters):
            self.assertFalse(preserve_chapters)
            self.assertEqual(len(rules), 1)
            return self.flash_plan(title, slides, [
                {"title": "确定验收条件", "start_slide": 1,
                 "points": [{"title": "制定检查单", "start_slide": 1}]},
                {"title": "执行验收", "start_slide": 2,
                 "points": [{"title": "检查实际输出", "start_slide": 2}]},
            ], preserve_chapters=False)

        self.planner.side_effect = plan_unnumbered
        uploaded = self.upload(deck([
            slide("先定义验收条件", "写出每条判断条件、通过示例和失败示例，然后将其汇总为一份检查单。"),
            slide("验证结果", "准备常见与边界输入，逐条比照检查单测试实际输出，并记录出现差异的条件。"),
        ]))
        base = f"/api/documents/{uploaded.json()['id']}"
        response = self.client.post(f"{base}/parse")
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(len(response.json()["outline"]["chapters"]), 2)
        preview = self.client.get(f"{base}/pptx-preview").json()
        self.assertFalse(any("已按幻灯片顺序建立一个章节" in warning for warning in preview["warnings"]))

    def test_explicit_pro_uses_an_independent_outline_and_preserves_default_flash(self):
        def plan(title, slides, rules, *, preserve_chapters, model="deepseek-v4-flash"):
            result = self.flash_plan(title, slides, rules, preserve_chapters=preserve_chapters)
            return PptxStructurePlan(result.chapters, result.details, [], model=model)

        self.planner.side_effect = plan
        original_id = self.upload(self.sample()).json()["id"]
        parse_url = f"/api/documents/{original_id}/parse"
        self.client.post(parse_url).raise_for_status()
        choice = {"structure_model": "deepseek-v4-pro"}
        response = self.client.post(parse_url, json=choice)
        self.assertEqual(response.status_code, 200, response.text)
        pro_id = response.json()["document"]["id"]
        self.assertNotEqual(pro_id, original_id)
        self.assertEqual(self.client.post(parse_url, json=choice).json()["document"]["id"], pro_id)
        self.assertEqual(self.store.get_pptx_preview(pro_id)["structure_strategy"], "pro")
        self.assertEqual(self.store.get_pptx_preview(pro_id)["structure_model"], choice["structure_model"])
        self.assertEqual(self.store.get_pptx_preview(original_id)["structure_model"], "deepseek-v4-flash")
        self.assertEqual(self.planner.call_count, 2)

    def test_binding_freezes_pptx_course_context_and_rejects_mutated_goals(self):
        self.planner.side_effect = self.flash_plan
        doc_id = self.upload(self.sample()).json()["id"]
        self.client.post(f"/api/documents/{doc_id}/parse").raise_for_status()
        session = self.root / "bound-pptx"
        session.mkdir()
        with patch("src.services.documents.binding.get_document_store", return_value=self.store):
            binding = bind_textbook_workspace(session, document_id=doc_id)
            self.assertEqual(binding.input_teaching_context_path, f"textbook-input/{doc_id}/teaching-context.json")
            context_path = session / binding.input_teaching_context_path
            raw = context_path.read_bytes()
            stored = json.loads(raw)
            self.assertEqual(stored["throughline"], "先定义合格交付物，再用核对表发现和修正错误。")
            self.assertEqual(stored["chapter_goals"]["chapter-1"], "完成第 1 讲的操作检查")
            self.assertEqual(binding.teaching_context_sha256, hashlib.sha256(raw).hexdigest())
            self.assertEqual(bind_textbook_workspace(session), binding)

            workflow_path = session / binding.output_outline_path
            workflow_bytes = workflow_path.read_bytes()
            workflow = json.loads(workflow_bytes)
            workflow["chapters"][0]["points"][0]["learning_goal"] = "错误的目标"
            workflow_path.write_text(json.dumps(workflow), encoding="utf-8")
            with self.assertRaisesRegex(TextbookBindingError, "learning_goal"):
                bind_textbook_workspace(session)

            workflow_path.write_bytes(workflow_bytes)
            context_path.write_bytes(raw + b" ")
            with self.assertRaisesRegex(TextbookBindingError, "PPT 教学上下文文件"):
                bind_textbook_workspace(session)

    def test_legacy_base_is_readable_and_upgrades_idempotently_to_a_separate_revision(self):
        doc_id = self.upload(self.sample()).json()["id"]

        def parse_legacy(path, **kwargs):
            parsed = parse_pptx_document(path, **kwargs)
            parsed["pptx_preview"] = {
                key: parsed["pptx_preview"][key] for key in ("slide_count", "hidden_slides", "low_text_slides", "warnings")
            }
            return parsed

        old = self.store.parse(doc_id, parser=parse_legacy, parser_name=PPTX_PARSER_NAME)
        base = f"/api/documents/{doc_id}"
        old_md = self.client.get(f"{base}/markdown").text
        old_preview = self.client.get(f"{base}/pptx-preview").json()
        self.assertNotIn("processing_version", old_preview)
        self.planner.side_effect = self.flash_plan
        result = self.client.post(f"{base}/parse")
        self.assertEqual(result.status_code, 200, result.text)
        updated = result.json()
        self.assertNotEqual(updated["document"]["id"], doc_id)
        updated_preview = self.client.get(f"/api/documents/{updated['document']['id']}/pptx-preview").json()
        self.assertEqual(updated_preview["processing_version"], PPTX_PROCESSING_VERSION)
        self.assertEqual(updated_preview["structure_strategy"], "flash")
        self.assertEqual(self.client.post(f"{base}/parse").json(), updated)
        self.assertEqual(self.client.get(f"{base}/outline").json(), old["outline"])
        self.assertEqual(self.client.get(f"{base}/markdown").text, old_md)
        self.assertEqual(self.client.get(f"{base}/pptx-preview").json(), old_preview)
        self.planner.assert_called_once()

    def test_retry_from_rule_fallback_produces_an_immutable_flash_revision(self):
        doc_id = self.upload(self.sample()).json()["id"]
        base = f"/api/documents/{doc_id}"
        initial = self.client.post(f"{base}/parse")
        self.assertEqual(initial.status_code, 200, initial.text)
        rules = initial.json()
        fallback_preview = self.client.get(f"{base}/pptx-preview").json()
        self.assertEqual(fallback_preview["structure_strategy"], "rules")
        self.assertIn("规则纲要供编辑", fallback_preview["warnings"])

        self.planner.side_effect = self.flash_plan
        retry = {"retry_structure": True}
        successful = self.client.post(f"{base}/parse", json=retry)
        self.assertEqual(successful.status_code, 200, successful.text)
        promoted = successful.json()
        promoted_id = promoted["document"]["id"]
        self.assertNotEqual(promoted_id, doc_id)
        self.assertEqual(self.client.post(f"{base}/parse", json=retry).json(), promoted)
        self.assertEqual(self.client.post(f"{base}/parse").json(), rules)
        self.assertEqual(self.client.get(f"{base}/pptx-preview").json(), fallback_preview)
        promotion_preview = self.client.get(f"/api/documents/{promoted_id}/pptx-preview").json()
        self.assertEqual(promotion_preview["structure_strategy"], "flash")
        self.assertEqual(self.client.post(f"/api/documents/{promoted_id}/parse", json=retry).status_code, 422)
        self.assertEqual(self.client.get(f"/api/documents/{promoted_id}/outline").json(), promoted["outline"])
        self.assertEqual(self.planner.call_count, 2)


if __name__ == "__main__":
    unittest.main()
