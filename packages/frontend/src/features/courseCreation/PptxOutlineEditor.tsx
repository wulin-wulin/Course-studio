import { Plus, Trash2 } from "lucide-react";
import type { PptxChapterCorrection, PptxOutlineCorrection, PptxPointCorrection, PptxPreview, TextbookOutline } from "./api";

export function buildPptxOutlineCorrection(outline: TextbookOutline): PptxOutlineCorrection {
  return {
    chapters: outline.chapters.map((chapter) => ({
      title: chapter.title,
      start_slide: chapter.page ?? 0,
      ...(chapter.learningGoal ? { learning_goal: chapter.learningGoal } : {}),
      points: chapter.points.map((point) => ({
        title: point.title,
        start_slide: point.page ?? 0,
        ...(point.learningGoal ? { learning_goal: point.learningGoal } : {}),
      })),
    })),
  };
}

export function validatePptxOutline(correction: PptxOutlineCorrection, slideCount: number): string {
  const firstChapter = correction.chapters[0];
  if (!firstChapter) return "PPT 纲要至少需要一章。";
  if (firstChapter.start_slide !== 1) return "第一章必须从原课件第 1 页开始。";
  for (const [chapterIndex, chapter] of correction.chapters.entries()) {
    const nextStart = correction.chapters[chapterIndex + 1]?.start_slide ?? slideCount + 1;
    const chapterName = `第 ${chapterIndex + 1} 章`;
    if (!chapter.title.trim()) return `请填写${chapterName}的标题。`;
    if (!Number.isInteger(chapter.start_slide) || chapter.start_slide < 1 || chapter.start_slide > slideCount) {
      return `${chapterName}的起始页必须是 1 至 ${slideCount} 的整数。`;
    }
    if (nextStart <= chapter.start_slide) return "各章起始页须按原课件页序严格递增。";
    let previous = chapter.start_slide - 1;
    for (const [pointIndex, point] of (chapter.points ?? []).entries()) {
      const pointName = `${chapterName}第 ${pointIndex + 1} 节`;
      if (!point.title.trim()) return `请填写${pointName}的标题。`;
      if (!Number.isInteger(point.start_slide) || point.start_slide <= previous || point.start_slide >= nextStart) {
        return `${pointName}的起始页须在本章范围内，并按页序严格递增。`;
      }
      previous = point.start_slide;
    }
  }
  return "";
}

type PptxOutlineEditorProps = {
  preview: PptxPreview;
  draft: PptxOutlineCorrection;
  disabled: boolean;
  onChange: (draft: PptxOutlineCorrection) => void;
};

export function PptxOutlineEditor({ preview, draft, disabled, onChange }: PptxOutlineEditorProps) {
  const updateChapter = (chapterIndex: number, chapter: PptxChapterCorrection) => {
    onChange({ chapters: draft.chapters.map((item, index) => index === chapterIndex ? chapter : item) });
  };

  const addChapter = () => {
    const lastChapter = draft.chapters.at(-1);
    const lastPage = lastChapter?.points?.at(-1)?.start_slide ?? lastChapter?.start_slide ?? 0;
    onChange({ chapters: [...draft.chapters, {
      title: "",
      start_slide: lastPage < preview.slideCount ? lastPage + 1 : 0,
      points: [],
    }] });
  };

  const removeChapter = (chapterIndex: number) => {
    const chapters = draft.chapters.filter((_, index) => index !== chapterIndex);
    if (chapterIndex === 0 && chapters[0]) chapters[0] = { ...chapters[0], start_slide: 1 };
    onChange({ chapters });
  };

  const strategy = preview.structureStrategy === "flash" ? "Flash 智能纲要"
    : preview.structureStrategy === "pro" ? "Pro 智能纲要"
    : preview.structureStrategy === "manual" ? "已保存的纲要" : "规则纲要";

  return (
    <fieldset disabled={disabled} className="min-w-0 space-y-2.5 rounded-xl border border-border bg-surface p-3 disabled:opacity-65">
      <legend className="px-1 text-xs font-semibold text-text-primary">确认 PPT 纲要</legend>
      <p className="text-xs font-medium text-text-primary">
        {strategy} · {preview.slideCount} 页
        {preview.notesSlideCount !== undefined && ` · ${preview.notesSlideCount} 页含讲稿`}
      </p>
      <p className="text-xs leading-relaxed text-text-secondary">
        可调整章节与知识点的标题、起始页和学习目标。
      </p>
      {preview.courseGoal && <p className="text-xs leading-relaxed text-text-secondary">{preview.courseGoal}</p>}
      {preview.hiddenSlides.length > 0 && (
        <p className="break-words text-xs text-text-secondary">隐藏页：{preview.hiddenSlides.join("、")}</p>
      )}
      {preview.lowTextSlides.length > 0 && (
        <p className="break-words text-xs text-text-secondary">文字较少的页：{preview.lowTextSlides.join("、")}</p>
      )}
      {preview.warnings.length > 0 && (
        <ul className="space-y-1 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-2 text-xs leading-relaxed text-warning-text">
          {preview.warnings.map((warning, index) => <li key={index}>{warning}</li>)}
        </ul>
      )}
      {draft.chapters.map((chapter, chapterIndex) => (
        <details key={chapterIndex} open={chapterIndex === 0} className="space-y-2 rounded-lg border border-border bg-cream/45 p-2.5">
          <summary className="cursor-pointer break-words text-xs font-medium text-text-primary">
            {chapter.title || `第 ${chapterIndex + 1} 章`} · {pageRange(chapter.start_slide, (draft.chapters[chapterIndex + 1]?.start_slide ?? preview.slideCount + 1) - 1)} · {chapter.points?.length ?? 0} 个知识点
          </summary>
          <div className="flex items-end gap-1.5">
            <OutlineRow
              label={`第 ${chapterIndex + 1} 章`}
              title={chapter.title}
              page={chapter.start_slide}
              goal={chapter.learning_goal}
              slideCount={preview.slideCount}
              onChange={(fields) => updateChapter(chapterIndex, { ...chapter, ...fields })}
            />
            <button
              type="button"
              disabled={draft.chapters.length <= 1}
              aria-label={`删除第 ${chapterIndex + 1} 章`}
              title="删除本章"
              className={removeButtonClass}
              onClick={() => removeChapter(chapterIndex)}
            ><Trash2 className="h-3.5 w-3.5" /></button>
          </div>
          {(chapter.points ?? []).map((point, pointIndex) => (
            <div key={pointIndex} className="flex items-end gap-1.5 border-l border-primary/15 pl-2.5">
              <OutlineRow
                label={`${chapterIndex + 1}.${pointIndex + 1} 节`}
                title={point.title}
                page={point.start_slide}
                goal={point.learning_goal}
                evidenceRange={pageRange(
                  pointIndex === 0 ? chapter.start_slide : point.start_slide,
                  (chapter.points?.[pointIndex + 1]?.start_slide ?? draft.chapters[chapterIndex + 1]?.start_slide ?? preview.slideCount + 1) - 1,
                )}
                slideCount={preview.slideCount}
                onChange={(fields) => updateChapter(chapterIndex, {
                  ...chapter,
                  points: chapter.points?.map((existing, index) => index === pointIndex ? { ...existing, ...fields } : existing),
                })}
              />
              <button
                type="button"
                aria-label={`删除 ${chapterIndex + 1}.${pointIndex + 1} 节`}
                title="删除本节"
                className={removeButtonClass}
                onClick={() => updateChapter(chapterIndex, {
                  ...chapter,
                  points: chapter.points?.filter((_, index) => index !== pointIndex),
                })}
              ><Trash2 className="h-3.5 w-3.5" /></button>
            </div>
          ))}
          {chapter.points?.length === 0 && (
            <p className="text-xs text-text-secondary">未指定知识点，保存时系统会根据本章正文生成建议。</p>
          )}
          <button
            type="button"
            className={addButtonClass}
            onClick={() => {
              const points = chapter.points ?? [];
              const nextPage = (points.at(-1)?.start_slide ?? chapter.start_slide - 1) + 1;
              const chapterEnd = (draft.chapters[chapterIndex + 1]?.start_slide ?? preview.slideCount + 1) - 1;
              updateChapter(chapterIndex, {
                ...chapter,
                points: [...points, { title: "", start_slide: nextPage <= chapterEnd ? nextPage : 0 }],
              });
            }}
          ><Plus className="h-3.5 w-3.5" /> 添加知识点</button>
        </details>
      ))}
      <button type="button" className={addButtonClass} onClick={addChapter}>
        <Plus className="h-3.5 w-3.5" /> 添加章
      </button>
    </fieldset>
  );
}

const outlineInputClass = "h-8 w-full min-w-0 rounded-md border border-border bg-surface px-2 text-xs text-text-primary focus:border-primary focus:outline-none";
const addButtonClass = "inline-flex h-8 items-center gap-1 rounded-md border border-primary/25 bg-surface px-2 text-xs font-medium text-primary-text hover:bg-primary-light";
const removeButtonClass = "grid h-8 w-8 shrink-0 place-items-center rounded-md text-text-secondary hover:bg-surface hover:text-error disabled:opacity-35";

function pageRange(start: number, end: number): string {
  if (start <= 0 || end < start) return "页码待确认";
  return start === end ? `第 ${start} 页` : `第 ${start}–${end} 页`;
}

function OutlineRow({ label, title, page, goal, evidenceRange, slideCount, onChange }: {
  label: string;
  title: string;
  page: number;
  goal?: string;
  evidenceRange?: string;
  slideCount: number;
  onChange: (fields: Partial<PptxPointCorrection>) => void;
}) {
  return (
    <div className="grid min-w-0 flex-1 grid-cols-[minmax(0,1fr)_5.25rem] items-end gap-2">
      <label className="min-w-0 space-y-1 text-xs font-medium text-text-primary">
        <span className="block">{label}标题</span>
        <input className={outlineInputClass} value={title} onChange={(event) => onChange({ title: event.currentTarget.value })} />
      </label>
      <label className="space-y-1 text-xs text-text-secondary">
        <span className="block">原课件起始页</span>
        <input
          className={outlineInputClass}
          type="number"
          min={1}
          max={slideCount}
          step={1}
          aria-label={`${label}原课件起始页`}
          value={page || ""}
          onChange={(event) => onChange({ start_slide: event.currentTarget.valueAsNumber || 0 })}
        />
      </label>
      {evidenceRange && <p className="col-span-2 text-xs text-text-secondary">原课件{evidenceRange}</p>}
      <label className="col-span-2 space-y-1 text-xs text-text-secondary">
        <span className="block">学习目标</span>
        <input
          className={outlineInputClass}
          aria-label={`${label}学习目标`}
          maxLength={240}
          value={goal ?? ""}
          onChange={(event) => onChange({ learning_goal: event.currentTarget.value || undefined })}
        />
      </label>
    </div>
  );
}
