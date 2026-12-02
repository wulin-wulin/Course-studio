"""HTTP API for PDF, Markdown and PPTX textbook uploads and outline extraction.

The upload is intentionally separate from the course creation WebSocket.  A
source document is persisted and parsed first, then its immutable outline can
be bound to one course-creation conversation by document id.  This keeps
retries safe and prevents a partially parsed document from entering the course
store.
"""

from __future__ import annotations

import asyncio
from typing import Annotated, Any, Callable, Literal, TypeVar

from fastapi import APIRouter, HTTPException, UploadFile, status
from fastapi.responses import PlainTextResponse
from pydantic import BaseModel, ConfigDict, Field, StringConstraints, model_validator

from ..config import settings
from ..services.documents import (
    DocumentConflictError,
    DocumentError,
    DocumentNotFoundError,
    DocumentParseError,
    DocumentParserUnavailableError,
    DocumentStorageError,
    DocumentTooLargeError,
    DocumentUnsupportedMediaTypeError,
    DocumentValidationError,
    get_document_store,
)
from ..services.documents.local_parser import parse_pdf_outline
from ..services.documents.markdown_parser import parse_markdown_document
from ..services.documents.mineru_parser import parse_mineru_pdf
from ..services.documents.store import PPTX_LEARNING_GOAL_MAX_CHARS, PPTX_MEDIA_TYPE


router = APIRouter()
T = TypeVar("T")
SlideTitle = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)]
LearningGoal = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=PPTX_LEARNING_GOAL_MAX_CHARS)]
SlideNumber = Annotated[int, Field(strict=True, ge=1)]


class SlidePoint(BaseModel):
    model_config = ConfigDict(extra="forbid")

    title: SlideTitle
    start_slide: SlideNumber
    learning_goal: LearningGoal | None = None


class SlideChapter(SlidePoint):
    points: list[SlidePoint] = Field(default_factory=list, max_length=600)


class DocumentParseRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    chapters: list[SlideChapter] | None = Field(default=None, min_length=1, max_length=600)
    retry_structure: bool = Field(default=False, strict=True)
    structure_model: Literal["deepseek-v4-flash", "deepseek-v4-pro"] | None = None

    @model_validator(mode="after")
    def check_action(self) -> DocumentParseRequest:
        if self.chapters is not None and (self.retry_structure or self.structure_model is not None):
            raise ValueError("保存 PPT 纲要时不能同时发起模型编排")
        if self.chapters is None and not self.retry_structure and self.structure_model is None:
            raise ValueError("请选择保存 PPT 纲要或发起模型编排")
        return self


async def _run(operation: Callable[..., T], *args: Any, **kwargs: Any) -> T:
    try:
        return await asyncio.to_thread(operation, *args, **kwargs)
    except DocumentNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    except DocumentUnsupportedMediaTypeError as exc:
        raise HTTPException(
            status_code=status.HTTP_415_UNSUPPORTED_MEDIA_TYPE,
            detail=str(exc),
        ) from exc
    except DocumentTooLargeError as exc:
        raise HTTPException(status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE, detail=str(exc)) from exc
    except DocumentConflictError as exc:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=str(exc)) from exc
    except DocumentParserUnavailableError as exc:
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=str(exc)) from exc
    except (DocumentParseError, DocumentValidationError) as exc:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=str(exc)) from exc
    except DocumentStorageError as exc:
        raise HTTPException(status_code=status.HTTP_500_INTERNAL_SERVER_ERROR, detail=str(exc)) from exc
    except DocumentError as exc:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=str(exc)) from exc


@router.post("", status_code=status.HTTP_201_CREATED)
async def upload_document(file: UploadFile):
    if not file.filename:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="缺少教材文件名")
    media_type = str(file.content_type or "").split(";", 1)[0].strip().lower()
    filename = file.filename.lower()
    is_markdown = (
        filename.endswith((".md", ".markdown"))
        or media_type in {"text/markdown", "application/markdown"}
    )
    store = get_document_store()
    try:
        if filename.endswith((".ppt", ".pptm")):
            raise HTTPException(status_code=415, detail="请将演示文稿另存为 .pptx 后上传")
        if filename.endswith(".pptx") or media_type == PPTX_MEDIA_TYPE:
            operation = store.create_pptx_upload
        else:
            operation = store.create_markdown_upload if is_markdown else store.create_upload
        return await _run(
            operation,
            file.file,
            filename=file.filename,
            content_type=file.content_type,
        )
    finally:
        await file.close()


@router.get("/{document_id}")
async def get_document(document_id: str):
    return await _run(get_document_store().get, document_id)


@router.post("/{document_id}/parse")
async def parse_document(document_id: str, request: DocumentParseRequest | None = None):
    return await _run(_parse_selected_document, document_id, request)


def _parse_selected_document(document_id: str, request: DocumentParseRequest | None = None):
    store = get_document_store()
    document = store.get(document_id)
    if document["content_type"] == PPTX_MEDIA_TYPE:
        options = request.model_dump(exclude_defaults=True) if request else {}
        return store.parse_pptx(document_id, **options)
    if request is not None:
        raise DocumentValidationError("仅 PPTX 文档支持幻灯片结构编辑")
    if document.get("content_type") == "text/markdown":
        return store.parse(
            document_id,
            parser=parse_markdown_document,
            parser_name="markdown-import",
        )
    mode = settings.document_parser
    use_mineru = mode == "mineru" or (
        mode == "auto" and bool(settings.mineru_api_token.strip())
    )
    parser = parse_mineru_pdf if use_mineru else parse_pdf_outline
    parser_name = f"mineru-{settings.mineru_model_version}" if use_mineru else "local-pdftotext"
    return store.parse(
        document_id, parser=parser, parser_name=parser_name,
    )


@router.get("/{document_id}/pptx-preview")
async def get_pptx_preview(document_id: str):
    return await _run(get_document_store().get_pptx_preview, document_id)


@router.get("/{document_id}/outline")
async def get_document_outline(document_id: str):
    return await _run(get_document_store().get_outline, document_id)


@router.get("/{document_id}/material")
async def get_document_material(document_id: str):
    return await _run(get_document_store().get_material, document_id)


@router.get("/{document_id}/markdown")
async def get_document_markdown(document_id: str):
    content = await _run(get_document_store().get_markdown, document_id)
    return PlainTextResponse(content, media_type="text/markdown")
