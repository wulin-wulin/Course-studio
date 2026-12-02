from io import BytesIO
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
from src.services.documents.store import PPTX_MEDIA_TYPE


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


def deck(slides: list[str], *, external: bool = False) -> bytes:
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
            part = f"ppt/slides/slide{9 - index}.xml"
            archive.writestr(part, content)
            suffix = ' Target="https://example.invalid/slide.xml" TargetMode="External"' if external and index == 0 else f' Target="/{part}"'
            relationships.append(f'<Relationship Id="rId{index}" Type="{R}/slide"{suffix}/>')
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

    def upload(self, content: bytes, *, name: str = "课程课件.pptx"):
        return self.client.post(
            "/api/documents", files={"file": (name, content, "application/octet-stream")},
        )

    def sample(self):
        return deck([
            slide("课程封面"),
            slide("第1讲 基本方法", "第2讲只是这段正文中的一个引用。"),
            slide("1.1 操作要点", "原始第3页内容。", table=True),
            slide("隐藏数据", "该内容必须不可见。", hidden=True),
            slide("第2讲项目实践", "后续课程练习材料。"),
            slide("2.1 检查和验证", "原始第6页内容。"),
        ])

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


if __name__ == "__main__":
    unittest.main()
