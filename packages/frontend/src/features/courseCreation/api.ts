export type DocumentOutlineSummary = {
  title?: string;
  chapterCount?: number;
  knowledgePointCount?: number;
};

export type TextbookDocumentMetadata = {
  id: string;
  filename: string;
  contentType?: string;
  sizeBytes?: number;
  sha256?: string;
  status?: string;
  parser?: string;
  outlineSummary?: DocumentOutlineSummary;
};

export type CurriculumRequirementsSummary = {
  title?: string;
  unitCount?: number;
  requirementCount?: number;
};

export type CurriculumDocumentMetadata = {
  id: string;
  filename: string;
  contentType?: string;
  sizeBytes?: number;
  sha256?: string;
  status?: string;
  requirementsSummary?: CurriculumRequirementsSummary;
};

export type TextbookOutlinePoint = {
  id: string;
  title: string;
  order?: number;
  page?: number;
  learningGoal?: string;
};

export type TextbookOutlineChapter = {
  id: string;
  title: string;
  order?: number;
  page?: number;
  learningGoal?: string;
  points: TextbookOutlinePoint[];
};

export type TextbookOutline = {
  title?: string;
  chapters: TextbookOutlineChapter[];
};

export type PptxPointCorrection = {
  title: string;
  start_slide: number;
  learning_goal?: string;
};

export type PptxChapterCorrection = PptxPointCorrection & { points?: PptxPointCorrection[] };
export type PptxOutlineCorrection = { chapters: PptxChapterCorrection[] };
export type PptxParseAction = PptxOutlineCorrection | { retry_structure: true };

export type PptxPreview = {
  slideCount: number;
  hiddenSlides: number[];
  lowTextSlides: number[];
  warnings: string[];
  notesSlideCount?: number;
  structureStrategy?: "flash" | "pro" | "rules" | "manual";
  courseGoal?: string;
};

export class DocumentApiError extends Error {
  readonly status: number;

  constructor(message: string, status = 0) {
    super(message);
    this.name = "DocumentApiError";
    this.status = status;
  }
}

export async function uploadTextbookDocument(
  file: File,
  signal?: AbortSignal,
): Promise<TextbookDocumentMetadata> {
  const body = new FormData();
  body.append("file", file, file.name);
  const response = await fetch("/api/documents", {
    method: "POST",
    body,
    signal,
  });
  const payload = await readResponsePayload(response);
  if (!response.ok) {
    throw makeApiError(response.status, payload, "教材上传失败");
  }
  return parseDocumentMetadata(payload, { fallbackFilename: file.name });
}

export async function parseTextbookDocument(
  documentId: string,
  fallbackFilename = "",
  signal?: AbortSignal,
  action?: PptxParseAction,
): Promise<TextbookDocumentMetadata> {
  const response = await fetch(
    `/api/documents/${encodeURIComponent(documentId)}/parse`,
    {
      method: "POST",
      signal,
      ...(action && {
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(action),
      }),
    },
  );
  const payload = await readResponsePayload(response);
  if (!response.ok) {
    throw makeApiError(response.status, payload, "教材解析失败");
  }
  const document = parseDocumentMetadata(payload, {
    fallbackId: documentId,
    fallbackFilename,
  });
  if (document.parser === "local-pdftotext") {
    throw new DocumentApiError(
      "本地解析仅提取了 PDF 目录。请在「MinerU 设置」选择「在线 MinerU」，保存后点击「重试」重新解析。",
    );
  }
  return document;
}

export async function fetchTextbookOutline(
  documentId: string,
  signal?: AbortSignal,
): Promise<TextbookOutline> {
  const response = await fetch(
    `/api/documents/${encodeURIComponent(documentId)}/outline`,
    { cache: "no-store", signal },
  );
  const payload = await readResponsePayload(response);
  if (!response.ok) {
    throw makeApiError(response.status, payload, "教材纲要加载失败");
  }
  return parseTextbookOutline(payload);
}

export async function fetchPptxPreview(
  documentId: string,
  signal?: AbortSignal,
): Promise<PptxPreview> {
  const response = await fetch(
    `/api/documents/${encodeURIComponent(documentId)}/pptx-preview`,
    { cache: "no-store", signal },
  );
  const payload = await readResponsePayload(response);
  if (!response.ok) {
    throw makeApiError(response.status, payload, "PPT 课件预览加载失败");
  }
  if (!isRecord(payload) || !isPositiveInteger(payload.slide_count)) {
    throw new DocumentApiError("PPT 课件预览缺少有效页数");
  }
  const slideCount = payload.slide_count;
  const strategy = payload.structure_strategy;
  const notes = payload.notes_slide_count;
  const readSlides = (values: unknown): number[] => {
    if (!Array.isArray(values)) return [];
    return values.filter((value) => isPositiveInteger(value) && value <= slideCount);
  };
  return {
    slideCount,
    hiddenSlides: readSlides(payload.hidden_slides),
    lowTextSlides: readSlides(payload.low_text_slides),
    ...(typeof notes === "number" && Number.isInteger(notes) && notes >= 0 && notes <= slideCount ? { notesSlideCount: notes } : {}),
    ...(strategy === "flash" || strategy === "pro" || strategy === "rules" || strategy === "manual" ? { structureStrategy: strategy } : {}),
    ...optionalString("courseGoal", payload.course_goal),
    warnings: Array.isArray(payload.warnings)
      ? payload.warnings.filter((value): value is string => typeof value === "string" && Boolean(value.trim()))
      : [],
  };
}

export async function uploadCurriculumDocument(
  file: File,
  signal?: AbortSignal,
): Promise<CurriculumDocumentMetadata> {
  const body = new FormData();
  body.append("file", file, file.name);
  const response = await fetch("/api/curricula", {
    method: "POST",
    body,
    signal,
  });
  const payload = await readResponsePayload(response);
  if (!response.ok) {
    throw makeApiError(response.status, payload, "培养方案上传失败");
  }
  return parseCurriculumDocumentMetadata(payload, {
    fallbackFilename: file.name,
  });
}

export async function parseCurriculumDocument(
  documentId: string,
  fallbackFilename = "",
  signal?: AbortSignal,
): Promise<CurriculumDocumentMetadata> {
  const response = await fetch(
    `/api/curricula/${encodeURIComponent(documentId)}/parse`,
    { method: "POST", signal },
  );
  const payload = await readResponsePayload(response);
  if (!response.ok) {
    throw makeApiError(response.status, payload, "培养方案解析失败");
  }
  return parseCurriculumDocumentMetadata(payload, {
    fallbackId: documentId,
    fallbackFilename,
  });
}

function parseDocumentMetadata(
  payload: unknown,
  fallback: { fallbackId?: string; fallbackFilename?: string } = {},
): TextbookDocumentMetadata {
  if (!isRecord(payload)) {
    throw new DocumentApiError("文档服务返回了无效响应");
  }
  const candidate = isRecord(payload.document) ? payload.document : payload;
  const id =
    readString(candidate, "id", "document_id") ||
    fallback.fallbackId?.trim() ||
    "";
  const filename =
    readString(candidate, "filename", "original_filename", "name") ||
    fallback.fallbackFilename?.trim() ||
    "";
  if (!id || !filename) {
    throw new DocumentApiError("文档响应缺少 id 或 filename");
  }
  const outlineValue =
    candidate.outline_summary ??
    candidate.outlineSummary ??
    payload.outline_summary ??
    payload.outlineSummary;
  const outlineSummary = parseOutlineSummary(outlineValue);
  return {
    id,
    filename,
    ...optionalString(
      "contentType",
      candidate.content_type ?? candidate.contentType,
    ),
    ...optionalNumber("sizeBytes", candidate.size_bytes ?? candidate.sizeBytes),
    ...optionalString("sha256", candidate.sha256),
    ...optionalString("status", candidate.status),
    ...optionalString("parser", candidate.parser),
    ...(outlineSummary ? { outlineSummary } : {}),
  };
}

function parseOutlineSummary(value: unknown): DocumentOutlineSummary | null {
  if (!isRecord(value)) return null;
  const summary: DocumentOutlineSummary = {
    ...optionalString("title", value.title),
    ...optionalNumber(
      "chapterCount",
      value.chapter_count ?? value.chapterCount ?? value.chapters,
    ),
    ...optionalNumber(
      "knowledgePointCount",
      value.knowledge_point_count ??
        value.knowledgePointCount ??
        value.point_count ??
        value.pointCount ??
        value.points,
    ),
  };
  return Object.keys(summary).length > 0 ? summary : null;
}

function parseCurriculumDocumentMetadata(
  payload: unknown,
  fallback: { fallbackId?: string; fallbackFilename?: string } = {},
): CurriculumDocumentMetadata {
  if (!isRecord(payload)) {
    throw new DocumentApiError("培养方案服务返回了无效响应");
  }
  const candidate = isRecord(payload.document) ? payload.document : payload;
  const id =
    readString(candidate, "id", "document_id") ||
    fallback.fallbackId?.trim() ||
    "";
  const filename =
    readString(candidate, "filename", "original_filename", "name") ||
    fallback.fallbackFilename?.trim() ||
    "";
  if (!id || !filename) {
    throw new DocumentApiError("培养方案响应缺少 id 或 filename");
  }
  const summaryValue =
    candidate.requirements_summary ??
    candidate.requirementsSummary ??
    candidate.summary ??
    payload.requirements_summary ??
    payload.requirementsSummary ??
    payload.summary;
  const requirementsSummary = parseCurriculumRequirementsSummary(summaryValue);
  return {
    id,
    filename,
    ...optionalString(
      "contentType",
      candidate.content_type ?? candidate.contentType,
    ),
    ...optionalNumber("sizeBytes", candidate.size_bytes ?? candidate.sizeBytes),
    ...optionalString("sha256", candidate.sha256),
    ...optionalString("status", candidate.status),
    ...(requirementsSummary ? { requirementsSummary } : {}),
  };
}

function parseCurriculumRequirementsSummary(
  value: unknown,
): CurriculumRequirementsSummary | null {
  if (!isRecord(value)) return null;
  const summary: CurriculumRequirementsSummary = {
    ...optionalString("title", value.title ?? value.course_title),
    ...optionalNumber(
      "unitCount",
      value.unit_count ?? value.unitCount ?? value.content_unit_count,
    ),
    ...optionalNumber(
      "requirementCount",
      value.requirement_count ?? value.requirementCount ?? value.requirements,
    ),
  };
  return Object.keys(summary).length > 0 ? summary : null;
}

function parseTextbookOutline(payload: unknown): TextbookOutline {
  const candidate =
    isRecord(payload) && isRecord(payload.outline) ? payload.outline : payload;
  if (!isRecord(candidate) || !Array.isArray(candidate.chapters)) {
    throw new DocumentApiError("教材纲要响应缺少 chapters");
  }
  const chapters = candidate.chapters.map((chapter, chapterIndex) => {
    if (!isRecord(chapter)) {
      throw new DocumentApiError(`第 ${chapterIndex + 1} 个章节格式无效`);
    }
    const id = readString(chapter, "id");
    const title = readString(chapter, "title");
    if (!id || !title || !Array.isArray(chapter.points)) {
      throw new DocumentApiError(`第 ${chapterIndex + 1} 个章节信息不完整`);
    }
    const points = chapter.points.map((point, pointIndex) => {
      if (!isRecord(point)) {
        throw new DocumentApiError(
          `章节“${title}”的第 ${pointIndex + 1} 个知识点格式无效`,
        );
      }
      const pointId = readString(point, "id");
      const pointTitle = readString(point, "title");
      if (!pointId || !pointTitle) {
        throw new DocumentApiError(
          `章节“${title}”的第 ${pointIndex + 1} 个知识点信息不完整`,
        );
      }
      return {
        id: pointId,
        title: pointTitle,
        ...optionalNumber("order", point.order),
        ...(isPositiveInteger(point.page) ? { page: point.page } : {}),
        ...optionalString("learningGoal", point.learning_goal),
      };
    });
    return {
      id,
      title,
      ...optionalNumber("order", chapter.order),
      ...(isPositiveInteger(chapter.page) ? { page: chapter.page } : {}),
      ...optionalString("learningGoal", chapter.learning_goal),
      points,
    };
  });
  return {
    ...optionalString("title", candidate.title),
    chapters,
  };
}

async function readResponsePayload(response: Response): Promise<unknown> {
  const text = await response.text();
  if (!text) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

function makeApiError(status: number, payload: unknown, fallback: string) {
  const detail = extractErrorDetail(payload);
  return new DocumentApiError(detail || `${fallback}（${status}）`, status);
}

function extractErrorDetail(payload: unknown): string {
  if (typeof payload === "string") return payload.trim();
  if (!isRecord(payload)) return "";
  const detail = payload.detail ?? payload.message ?? payload.error;
  if (typeof detail === "string") return detail.trim();
  if (isRecord(detail)) {
    return readString(detail, "message", "detail");
  }
  if (Array.isArray(detail)) {
    return detail
      .flatMap((item) => {
        if (!isRecord(item)) return [];
        const message = readString(item, "msg", "message", "detail");
        return message ? [message] : [];
      })
      .join("；");
  }
  return "";
}

function readString(value: Record<string, unknown>, ...keys: string[]) {
  for (const key of keys) {
    const candidate = value[key];
    if (typeof candidate === "string" && candidate.trim()) {
      return candidate.trim();
    }
  }
  return "";
}

function optionalString<Key extends string>(
  key: Key,
  value: unknown,
): Partial<Record<Key, string>> {
  return typeof value === "string" && value.trim()
    ? ({ [key]: value.trim() } as Record<Key, string>)
    : {};
}

function optionalNumber<Key extends string>(
  key: Key,
  value: unknown,
): Partial<Record<Key, number>> {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? ({ [key]: value } as Record<Key, number>)
    : {};
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0;
}
