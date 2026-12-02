import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  BookOpenCheck,
  CheckCircle2,
  FileText,
  Loader2,
  RotateCcw,
  Upload,
  X,
} from "lucide-react";
import {
  fetchPptxPreview,
  fetchTextbookOutline,
  parseTextbookDocument,
  uploadTextbookDocument,
  type PptxOutlineCorrection,
  type PptxParseAction,
  type PptxPreview,
  type TextbookDocumentMetadata,
} from "./api";
import { buildPptxOutlineCorrection, PptxOutlineEditor, validatePptxOutline } from "./PptxOutlineEditor";
import {
  isSupportedPdfTextbookFile,
  isSupportedMarkdownTextbookFile,
  isSupportedPptxTextbookFile,
  isSupportedTextbookFile,
  MARKDOWN_TEXTBOOK_FILE_ACCEPT,
  PDF_TEXTBOOK_FILE_ACCEPT,
  PPTX_TEXTBOOK_FILE_ACCEPT,
  TEXTBOOK_FILE_ACCEPT,
} from "./setup";

type ProcessingPhase = "idle" | "uploading" | "parsing" | "ready" | "error";
export type TextbookUploadFormat = "all" | "pdf" | "markdown" | "pptx";

type PdfCourseCreationFormProps = {
  disabled?: boolean;
  externalError?: string;
  acceptedFormat?: TextbookUploadFormat;
  onReady: (document: TextbookDocumentMetadata) => void;
  onCancel: () => void;
};

export function PdfCourseCreationForm({
  disabled = false,
  externalError = "",
  acceptedFormat = "all",
  onReady,
  onCancel,
}: PdfCourseCreationFormProps) {
  const [file, setFile] = useState<File | null>(null);
  const [document, setDocument] = useState<TextbookDocumentMetadata | null>(null);
  const [phase, setPhase] = useState<ProcessingPhase>("idle");
  const [error, setError] = useState("");
  const [pptxReview, setPptxReview] = useState<{
    preview: PptxPreview;
    applied: PptxOutlineCorrection;
    draft: PptxOutlineCorrection;
  } | null>(null);
  const pptxOnly = acceptedFormat === "pptx";
  const format = TEXTBOOK_FORMATS[acceptedFormat];
  const hasPptxChanges = pptxReview !== null && JSON.stringify(pptxReview.draft) !== JSON.stringify(pptxReview.applied);
  const inputRef = useRef<HTMLInputElement>(null);
  const requestRef = useRef<AbortController | null>(null);
  // Keep the successful upload identity separate from the display state. A
  // parse request can fail after the upload has completed; retrying that parse
  // should reuse the durable document instead of uploading the same bytes a
  // second time (and potentially creating another document record).
  const uploadedDocumentRef = useRef<TextbookDocumentMetadata | null>(null);

  useEffect(() => () => requestRef.current?.abort(), []);

  const processFile = useCallback(async (
    nextFile: File,
    existingDocument?: TextbookDocumentMetadata,
  ) => {
    requestRef.current?.abort();
    const controller = new AbortController();
    requestRef.current = controller;
    setFile(nextFile);
    setDocument(existingDocument ?? null);
    setPptxReview(null);
    if (!existingDocument) uploadedDocumentRef.current = null;
    setError("");
    setPhase(existingDocument ? "parsing" : "uploading");
    try {
      const uploaded =
        existingDocument ??
        (await uploadTextbookDocument(nextFile, controller.signal));
      if (controller.signal.aborted) return;
      uploadedDocumentRef.current = uploaded;
      setDocument(uploaded);
      setPhase("parsing");
      const parsed = await parseTextbookDocument(
        uploaded.id,
        uploaded.filename,
        controller.signal,
      );
      if (controller.signal.aborted) return;
      const readyDocument = {
        ...uploaded,
        ...parsed,
        filename: parsed.filename || uploaded.filename,
        sizeBytes: parsed.sizeBytes ?? uploaded.sizeBytes ?? nextFile.size,
      };
      uploadedDocumentRef.current = readyDocument;
      setDocument(readyDocument);
      if (pptxOnly) {
        const [outline, preview] = await Promise.all([
          fetchTextbookOutline(readyDocument.id, controller.signal),
          fetchPptxPreview(readyDocument.id, controller.signal),
        ]);
        if (controller.signal.aborted) return;
        const correction = buildPptxOutlineCorrection(outline);
        setPptxReview({ preview, applied: correction, draft: correction });
      }
      setPhase("ready");
    } catch (reason) {
      if (controller.signal.aborted) return;
      setPhase("error");
      setError(reason instanceof Error ? reason.message : "教材处理失败，请重试");
    } finally {
      if (requestRef.current === controller) requestRef.current = null;
    }
  }, [pptxOnly]);

  const chooseFile = (event: React.ChangeEvent<HTMLInputElement>) => {
    const nextFile = event.target.files?.[0];
    event.target.value = "";
    if (!nextFile) return;
    // Selecting a replacement (even one that fails local validation) cancels
    // any in-flight upload/parse for the previous file so its late response
    // cannot overwrite the new error state.
    requestRef.current?.abort();
    requestRef.current = null;
    // A newly chosen file can never reuse the previous upload identity,
    // including when local validation rejects the new file before
    // ``processFile`` is called.
    uploadedDocumentRef.current = null;
    setPptxReview(null);
    const supported = format.supports(nextFile);
    if (!supported) {
      setFile(nextFile);
      setDocument(null);
      setPhase("error");
      setError(format.unsupported);
      return;
    }
    if (nextFile.size <= 0) {
      setFile(nextFile);
      setDocument(null);
      setPhase("error");
      setError(format.empty);
      return;
    }
    void processFile(nextFile);
  };

  const reset = () => {
    requestRef.current?.abort();
    requestRef.current = null;
    setFile(null);
    setDocument(null);
    setPptxReview(null);
    uploadedDocumentRef.current = null;
    setPhase("idle");
    setError("");
  };

  const retry = () => {
    if (!file || !format.supports(file) || file.size <= 0) return;
    const existingDocument = uploadedDocumentRef.current ?? document ?? undefined;
    void processFile(file, existingDocument);
  };

  const updatePptxOutline = async (action: PptxParseAction) => {
    if (!document || requestRef.current) return;
    const controller = new AbortController();
    requestRef.current = controller;
    setError("");
    setPhase("parsing");
    try {
      const parsed = await parseTextbookDocument(document.id, document.filename, controller.signal, action);
      if (controller.signal.aborted) return;
      const [outline, updatedPreview] = await Promise.all([
        fetchTextbookOutline(parsed.id, controller.signal),
        fetchPptxPreview(parsed.id, controller.signal),
      ]);
      if (controller.signal.aborted) return;
      const correctedDocument = { ...document, ...parsed };
      uploadedDocumentRef.current = correctedDocument;
      setDocument(correctedDocument);
      const correction = buildPptxOutlineCorrection(outline);
      setPptxReview({ preview: updatedPreview, draft: correction, applied: correction });
    } catch (reason) {
      if (!controller.signal.aborted) {
        setError(reason instanceof Error ? reason.message : "PPT 纲要处理失败，请重试");
      }
    } finally {
      if (requestRef.current === controller) {
        requestRef.current = null;
        setPhase("ready");
      }
    }
  };

  const confirm = () => {
    if (!document || requestRef.current) return;
    if (!pptxOnly) {
      onReady(document);
      return;
    }
    if (!pptxReview) return;
    const { draft, preview } = pptxReview;
    const issue = validatePptxOutline(draft, preview.slideCount);
    if (issue) {
      setError(issue);
      return;
    }
    if (hasPptxChanges) {
      void updatePptxOutline(draft);
    } else {
      onReady(document);
    }
  };

  const busy = phase === "uploading" || phase === "parsing";
  const progress = phase === "uploading" ? 38 : phase === "parsing" ? 76 : phase === "ready" ? 100 : 0;
  const visibleError = error || externalError;
  const summary = document?.outlineSummary;
  const canRetry = phase === "error" && file && file.size > 0 && format.supports(file);

  return (
    <section
      aria-live="polite"
      className="max-h-[min(58vh,560px)] overflow-y-auto rounded-2xl border border-primary/25 bg-gradient-to-b from-primary-light/80 to-surface shadow-md"
    >
      <div className="sticky top-0 z-10 flex items-start gap-2.5 border-b border-primary/15 bg-primary-light/95 px-3.5 py-3 backdrop-blur-sm">
        <div className="grid h-8 w-8 shrink-0 place-items-center rounded-xl bg-primary text-white shadow-sm">
          <FileText className="h-4 w-4" />
        </div>
        <div className="min-w-0">
          <div className="text-xs font-semibold text-primary-text">
            {format.title}
          </div>
          <div className="mt-0.5 text-xs leading-relaxed text-text-secondary">
            {format.description}
          </div>
        </div>
      </div>

      <div className="space-y-3 p-3.5">
        {!file ? (
          <button
            type="button"
            onClick={() => inputRef.current?.click()}
            disabled={disabled}
            className="grid min-h-32 w-full place-items-center content-center gap-2 rounded-xl border border-dashed border-primary/35 bg-surface/80 px-4 py-5 text-center transition-colors hover:border-primary/60 hover:bg-primary-light/45 disabled:cursor-not-allowed disabled:opacity-55"
          >
            <span className="grid h-10 w-10 place-items-center rounded-xl bg-primary-light text-primary">
              <Upload className="h-5 w-5" />
            </span>
            <strong className="text-xs text-text-primary">{format.choose}</strong>
            <span className="text-xs text-text-secondary">选择后会自动上传并解析</span>
          </button>
        ) : (
          <div className="rounded-xl border border-border bg-surface p-3">
            <div className="flex items-start gap-2.5">
              <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-primary-light text-primary">
                <FileText className="h-4 w-4" />
              </span>
              <div className="min-w-0 flex-1">
                <strong className="block truncate text-xs text-text-primary">
                  {document?.filename || file.name}
                </strong>
                <span className="mt-0.5 block text-xs text-text-secondary">
                  {formatFileSize(document?.sizeBytes ?? file.size)}
                </span>
              </div>
              {!busy && (
                <button
                  type="button"
                  onClick={reset}
                  disabled={disabled}
                  className="grid h-7 w-7 shrink-0 place-items-center rounded-md text-text-secondary hover:bg-cream hover:text-text-primary disabled:opacity-50"
                  title="移除教材"
                  aria-label="移除教材"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>

            {phase !== "error" && (
              <div className="mt-3">
                <div className="flex items-center justify-between text-xs">
                  <span className="inline-flex items-center gap-1.5 font-medium text-primary-text">
                    {busy ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <CheckCircle2 className="h-3.5 w-3.5" />
                    )}
                    {pptxOnly && phase === "parsing" ? "正在读取课件并处理 PPT 纲要" : phaseLabel(phase, acceptedFormat !== "all")}
                  </span>
                  <span className="text-text-secondary">{progress}%</span>
                </div>
                <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-cream-dark">
                  <div
                    className="h-full rounded-full bg-primary transition-[width] duration-500"
                    style={{ width: `${progress}%` }}
                  />
                </div>
              </div>
            )}
          </div>
        )}

        {phase === "ready" && document && (
          <div className="rounded-xl border border-primary/20 bg-primary-light/55 p-3">
            <div className="flex items-start gap-2">
              <BookOpenCheck className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
              <div className="min-w-0">
                <strong className="block text-xs text-text-primary">
                  {format.ready}
                </strong>
                <p className="mt-1 text-xs leading-relaxed text-text-secondary">
                  {formatOutlineSummary(summary)}
                </p>
              </div>
            </div>
          </div>
        )}

        {pptxReview && pptxOnly && (
          <PptxOutlineEditor
            preview={pptxReview.preview}
            draft={pptxReview.draft}
            disabled={busy || disabled}
            onChange={(draft) => {
              setError("");
              setPptxReview({ ...pptxReview, draft });
            }}
          />
        )}

        {phase === "ready" && pptxReview?.preview.structureStrategy === "rules" && !hasPptxChanges && (
          <button
            type="button"
            onClick={() => void updatePptxOutline({ retry_structure: true })}
            disabled={disabled}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-primary/25 bg-surface px-3 text-xs font-semibold text-primary-text hover:bg-primary-light disabled:opacity-50"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            重新智能识别
          </button>
        )}

        {visibleError && (
          <div className="flex items-start gap-2 rounded-lg border border-error/20 bg-error/5 px-3 py-2 text-xs text-error">
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>{visibleError}</span>
          </div>
        )}

        <div className={`flex items-center justify-between gap-2 border-t border-border/70 ${pptxOnly ? "sticky bottom-0 z-10 -mx-3.5 -mb-3.5 bg-surface px-3.5 py-3" : "pt-3"}`}>
          <button
            type="button"
            onClick={onCancel}
            disabled={busy}
            className="rounded-lg px-2 py-1.5 text-xs font-medium text-text-secondary transition-colors hover:bg-cream hover:text-text-primary disabled:opacity-50"
          >
            取消
          </button>
          <div className="flex items-center gap-2">
            {canRetry && (
              <button
                type="button"
                onClick={retry}
                disabled={disabled}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-primary/25 bg-surface px-3 text-xs font-semibold text-primary-text hover:bg-primary-light disabled:opacity-50"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                重试
              </button>
            )}
            {phase === "ready" && document && (
              <button
                type="button"
                onClick={() => void confirm()}
                disabled={disabled || (pptxOnly && !pptxReview)}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-primary px-3 text-xs font-semibold text-white shadow-sm hover:bg-primary-hover disabled:opacity-50"
              >
                <BookOpenCheck className="h-3.5 w-3.5" />
                {hasPptxChanges ? "保存纲要修改" : acceptedFormat !== "all" ? "开始生成知识图谱" : "使用此教材创建"}
              </button>
            )}
          </div>
        </div>

        <input
          ref={inputRef}
          type="file"
          accept={format.accept}
          onChange={chooseFile}
          className="hidden"
        />
      </div>
    </section>
  );
}

const TEXTBOOK_FORMATS = {
  all: {
    accept: TEXTBOOK_FILE_ACCEPT,
    supports: isSupportedTextbookFile,
    title: "上传教材文件",
    description: "支持 PDF 和结构化 Markdown。上传 PDF 时请在「MinerU 设置」启用在线解析。",
    choose: "选择 PDF 或 Markdown 教材",
    ready: "教材结构解析完成",
    unsupported: "请选择 PDF 或 Markdown 格式的教材文件（.pdf、.md）",
    empty: "教材文件为空，请选择有效的 PDF 或 Markdown 文件",
  },
  pdf: {
    accept: PDF_TEXTBOOK_FILE_ACCEPT,
    supports: isSupportedPdfTextbookFile,
    title: "上传 PDF 生成知识森林",
    description: "PDF 课程需要教材正文。请在「MinerU 设置」选择「在线 MinerU」，再上传并解析。",
    choose: "选择 PDF 教材",
    ready: "PDF 教材解析完成",
    unsupported: "请选择 PDF 格式的教材文件（.pdf）",
    empty: "教材文件为空，请选择有效的 PDF 文件",
  },
  markdown: {
    accept: MARKDOWN_TEXTBOOK_FILE_ACCEPT,
    supports: isSupportedMarkdownTextbookFile,
    title: "从 Markdown 生成知识图谱",
    description: "上传 MinerU 输出的 full.md 或结构化 Markdown，系统将读取章节、知识点和正文内容。",
    choose: "选择 Markdown 教材",
    ready: "Markdown 教材解析完成",
    unsupported: "请选择 Markdown 格式的教材文件（.md、.markdown）",
    empty: "教材文件为空，请选择有效的 Markdown 文件",
  },
  pptx: {
    accept: PPTX_TEXTBOOK_FILE_ACCEPT,
    supports: isSupportedPptxTextbookFile,
    title: "从 PPT 生成知识图谱",
    description: "上传一份已排好顺序的 .pptx 课件。解析完成后，可核对和调整纲要。",
    choose: "选择 PPTX 课件",
    ready: "PPT 课件解析完成",
    unsupported: "请选择 PowerPoint 演示文稿（.pptx）",
    empty: "PPTX 文件为空，请选择有效的课件",
  },
};

function phaseLabel(phase: ProcessingPhase, dedicatedFormat = false) {
  switch (phase) {
    case "uploading":
      return "正在上传教材";
    case "parsing":
      return "正在整理教材结构与正文材料";
    case "ready":
      return dedicatedFormat
        ? "解析完成，请确认后生成知识图谱"
        : "解析完成，请确认后开始课程创建";
    case "error":
      return "处理失败";
    default:
      return "等待选择教材";
  }
}

function formatFileSize(bytes: number) {
  if (!Number.isFinite(bytes) || bytes <= 0) return "文件大小未知";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatOutlineSummary(summary: TextbookDocumentMetadata["outlineSummary"]) {
  if (!summary) return "章节与知识点范围已经就绪，即将进入结构审核和内容扩充流程。";
  const metrics = [
    typeof summary.chapterCount === "number" ? `${summary.chapterCount} 个章节` : "",
    typeof summary.knowledgePointCount === "number"
      ? `${summary.knowledgePointCount} 个知识点`
      : "",
  ].filter(Boolean);
  const prefix = summary.title ? `《${summary.title}》` : "";
  return `${prefix}${metrics.length > 0 ? `${prefix ? " · " : ""}${metrics.join(" · ")}` : "教材纲要已就绪"}`;
}
