from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from xml.sax.saxutils import escape
from zipfile import ZIP_DEFLATED, ZipFile

from src.services.documents import DocumentParseError
from src.services.documents.pptx_parser import parse_pptx_document
from src.services.documents.store import PPTX_PROCESSING_VERSION
from tests.test_pptx_documents import A, P, R, R_PACKAGE, deck, slide


def notes(*paragraphs: str) -> str:
    body = "".join(f"<a:p><a:r><a:t>{escape(text)}</a:t></a:r></a:p>" for text in paragraphs)
    return f"""
      <p:notes xmlns:p="{P}" xmlns:a="{A}">
        <p:cSld><p:spTree>
          <p:sp><p:nvSpPr><p:nvPr><p:ph type="sldNum"/></p:nvPr></p:nvSpPr>
            <p:txBody><a:p><a:r><a:t>NOT A NOTE SLIDE NUMBER</a:t></a:r></a:p></p:txBody>
          </p:sp>
          <p:sp><p:nvSpPr><p:cNvPr hidden="1"/><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr>
            <p:txBody><a:p><a:r><a:t>NOT A VISIBLE NOTE BODY</a:t></a:r></a:p></p:txBody>
          </p:sp>
          <p:sp><p:nvSpPr><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr>
            <p:txBody>{body}</p:txBody>
          </p:sp>
        </p:spTree></p:cSld>
      </p:notes>
    """


def with_notes(
    source: bytes,
    parts: dict[int, str],
    *,
    target: str | None = None,
    add_native_sections: bool = False,
    reverse_owners: dict[int, str] | None = None,
) -> bytes:
    output = BytesIO()
    with ZipFile(BytesIO(source)) as original, ZipFile(output, "w", ZIP_DEFLATED) as package:
        for filename in original.namelist():
            data = original.read(filename)
            if add_native_sections and filename == "ppt/presentation.xml":
                data = data.decode().replace("</p:presentation>", """
                  <p:extLst><p:ext uri="test"><p14:sectionLst xmlns:p14="http://schemas.microsoft.com/office/powerpoint/2010/main">
                    <p14:section name="原生章一"><p14:sldIdLst><p14:sldId id="256"/></p14:sldIdLst></p14:section>
                    <p14:section name="原生章二"><p14:sldIdLst><p14:sldId id="257"/></p14:sldIdLst></p14:section>
                  </p14:sectionLst></p:ext></p:extLst>
                  </p:presentation>
                  """)
            package.writestr(filename, data)
        for slide_number, content in parts.items():
            # Deliberately use a different part index than the presentation order.
            note_name = f"notesSlide{20 + slide_number}.xml"
            package.writestr(f"ppt/notesSlides/{note_name}", content)
            relationship_target = target or (f"/ppt/notesSlides/{note_name}" if slide_number % 2 == 0
                                             else f"../notesSlides/{note_name}")
            package.writestr(
                f"ppt/slides/_rels/slide{10 - slide_number}.xml.rels",
                f'<Relationships xmlns="{R_PACKAGE}"><Relationship Id="rIdNotes" '
                f'Type="{R}/notesSlide" Target="{relationship_target}"/></Relationships>',
            )
            if reverse_owners and slide_number in reverse_owners:
                package.writestr(
                    f"ppt/notesSlides/_rels/{note_name}.rels",
                    f'<Relationships xmlns="{R_PACKAGE}"><Relationship Id="rIdSlide" '
                    f'Type="{R}/slide" Target="{reverse_owners[slide_number]}"/></Relationships>',
                )
    return output.getvalue()


class PptxNotesTests(unittest.TestCase):
    def parse(self, content: bytes, **options):
        with TemporaryDirectory() as temporary:
            path = Path(temporary) / "example.pptx"
            path.write_bytes(content)
            return parse_pptx_document(
                path, document_id="doc-" + "a" * 24, filename="示例.pptx", sha256="b" * 64,
                scan_pages=40, executable="", timeout_seconds=30, **options,
            )

    def test_notes_are_selected_by_actual_relationship_and_remain_source_page_bound(self):
        data = with_notes(deck([
            slide("第一张", "页面可见正文用来说明本次课程的主要目标和材料。"),
            slide("纯图解说"),
            slide("第三张", "真实正文。"),
            slide("隐藏页", "不能进入教材。", hidden=True),
            slide("第五张", "没有讲稿的页面保持可见原内容。"),
        ]), {
            1: notes("这里仅作示意，实际数值待核。", "# 原讲稿里的标题字符"),
            2: notes("此页的图片内容由作者在讲稿中解释，先演示再核对。"),
            3: notes("Click to add notes", "单击此处添加备注"),
            4: notes("这一条是隐藏讲稿。"),
        })
        result = self.parse(data)
        preview = result["pptx_preview"]
        self.assertEqual(preview["processing_version"], PPTX_PROCESSING_VERSION)
        self.assertEqual(preview["notes_slide_count"], 2)
        self.assertEqual(preview["hidden_slides"], [4])
        self.assertIn(2, preview["low_text_slides"])
        self.assertTrue(any("不计讲稿备注" in line for line in preview["warnings"]))
        text = result["markdown"]
        self.assertLess(text.index("页面可见正文"), text.index("这里仅作示意"))
        self.assertIn("\\# 原讲稿", text)
        self.assertIn("没有讲稿的页面保持可见原内容。", text)
        for omitted in ("Click to add notes", "隐藏讲稿", "NOT A NOTE SLIDE NUMBER", "NOT A VISIBLE NOTE BODY"):
            self.assertNotIn(omitted, text)
        sections = [section for section in result["material"]["sections"] if section["title"] == "讲稿备注"]
        self.assertEqual([section["page"] for section in sections], [1, 2])
        self.assertTrue(all(section["heading_path"][-2].startswith(f"幻灯片 {section['page']}")
                            for section in sections))
        referenced = {section_id for point in result["material"]["point_sources"] for section_id in point["section_ids"]}
        self.assertTrue(all(section["id"] in referenced for section in sections))

    def test_notes_only_deck_is_usable_but_not_a_visual_text_source(self):
        result = self.parse(with_notes(deck([slide("")]), {
            1: notes("仅图片中的步骤由讲稿明确说明，取此讲稿文字作为教学证据。"),
        }))
        self.assertEqual(result["pptx_preview"]["low_text_slides"], [1])
        self.assertEqual(result["pptx_preview"]["notes_slide_count"], 1)
        self.assertIn("### 1.1", result["markdown"])
        self.assertIn("##### 讲稿备注", result["markdown"])

    def test_notes_cannot_reference_files_outside_the_archive(self):
        with self.assertRaisesRegex(DocumentParseError, "超出演示文稿"):
            self.parse(with_notes(deck([slide("课件", "可见正文。")]), {
                1: notes("不会读入这条讲稿。"),
            }, target="../../../outside.xml"))

    def test_notes_reverse_relationship_if_present_must_agree_with_the_originating_slide(self):
        content = deck([slide("课件一", "第一页可见教材。"), slide("课件二", "第二页可见教材。")])
        parts = {1: notes("第一页的讲稿。")}
        valid = self.parse(with_notes(content, parts, reverse_owners={1: "../slides/slide9.xml"}))
        self.assertIn("第一页的讲稿。", valid["markdown"])
        with self.assertRaisesRegex(DocumentParseError, "逆向引用与原幻灯片不一致"):
            self.parse(with_notes(content, parts, reverse_owners={1: "/ppt/slides/slide8.xml"}))

    def test_notes_part_cannot_be_shared_between_visible_and_hidden_slides(self):
        data = with_notes(deck([
            slide("隐藏第一页", "隐藏内容。", hidden=True),
            slide("可见第二页", "可见内容。"),
        ]), {1: notes("隐藏讲稿"), 2: notes("可见讲稿")}, target="../notesSlides/notesSlide21.xml")
        with self.assertRaisesRegex(DocumentParseError, "第 1 页指向同一个讲稿备注部件"):
            self.parse(data)

    def test_chapter_planner_receives_both_layers_and_returns_page_linked_goals(self):
        data = with_notes(deck([
            slide("第一页", "第一页的可见教材部分。"),
            slide("第二页", "第二页的可见教材部分。"),
        ]), {2: notes("第二页的讲稿。")}, add_native_sections=True)
        calls = []

        def planner(title, slides, proposed_chapters, *, preserve_chapters):
            self.assertTrue(preserve_chapters)
            self.assertEqual(title, "示例")
            self.assertEqual(slides[1].notes, ("第二页的讲稿。",))
            self.assertEqual(slides[1].blocks, ("第二页的可见教材部分。",))
            calls.append(proposed_chapters)
            candidates = [
                {"title": proposed["title"], "start_slide": i,
                 "points": [{"title": f"点 {i}", "start_slide": i}]}
                for i, proposed in enumerate(proposed_chapters, 1)
            ]
            details = [
                {**chapter, "learning_goal": f"章目标 {i}",
                 "points": [{**point, "learning_goal": f"点目标 {i}"} for point in chapter["points"]]}
                for i, chapter in enumerate(candidates, 1)
            ]
            return SimpleNamespace(
                chapters=candidates, details={"course_goal": "课程目标", "chapters": details},
                model="deepseek-v4-flash", warnings=["规划提示"],
            )

        parsed = self.parse(data, chapter_planner=planner)
        self.assertEqual(len(calls), 1)
        self.assertEqual(parsed["pptx_preview"]["structure_strategy"], "flash")
        self.assertEqual(parsed["pptx_preview"]["structure_model"], "deepseek-v4-flash")
        self.assertEqual(parsed["pptx_preview"]["course_goal"], "课程目标")
        self.assertIn("规划提示", parsed["pptx_preview"]["warnings"])
        self.assertEqual(parsed["outline"]["chapters"][1]["learning_goal"], "章目标 2")
        second_point = parsed["outline"]["chapters"][1]["points"][0]
        self.assertEqual((second_point["page"], second_point["learning_goal"]), (2, "点目标 2"))
        manual = self.parse(data, chapter_planner=planner, course_goal="编辑后的课程目标", chapters=[{
            "title": "手工章节", "start_slide": 1, "learning_goal": "手工章目标",
            "points": [{"title": "手工小节", "start_slide": 2, "learning_goal": "手工小节目标"}],
        }])
        self.assertEqual(len(calls), 1)
        self.assertEqual(manual["pptx_preview"]["structure_strategy"], "manual")
        self.assertEqual(manual["pptx_preview"]["course_goal"], "编辑后的课程目标")
        self.assertEqual(manual["outline"]["chapters"][0]["points"][0]["learning_goal"], "手工小节目标")


if __name__ == "__main__":
    unittest.main()
