/** Curated semantic labels for existing titles; other courses use their own keywords. */
const curatedTitleStages: Record<string, readonly [string, string, string]> = {
  "智能体的自主性与工作定义": ["智能体", "智能体的自主性", "智能体自主性与工作定义"],
  "四器官与ReAct循环": ["ReAct", "ReAct循环", "四器官与ReAct循环"],
  "智能体的三次技术跃迁": ["技术跃迁", "三次技术跃迁", "智能体三次技术跃迁"],
  "工具接口、技能与运行框架": ["工具接口", "工具接口与技能", "工具接口、技能与框架"],
  "工作流选型与人工审核责任": ["工作流", "工作流选型", "工作流选型与人工审核"],
  "WorkBuddy入门与任务提示": ["WorkBuddy", "WorkBuddy入门", "WorkBuddy入门与任务提示"],
  "五类核心对象与权限配置": ["核心对象", "五类核心对象", "五类核心对象与权限"],
  "模型档位与Max开关": ["模型档位", "模型档位与Max", "模型档位与Max开关"],
  "七种教育应用案例": ["教育应用", "七种教育应用", "七种教育应用案例"],
  "分阶段交付与验收": ["交付", "分阶段交付", "分阶段交付与验收"],
  "浏览器取数与安全边界": ["浏览器", "浏览器取数", "浏览器取数与安全边界"],
  "知识管理的三类应用": ["知识管理", "知识管理应用", "知识管理三类应用"],
  "教育数据与课堂视频分析": ["教育数据", "教育数据与课堂视频", "教育数据与课堂视频分析"],
  "技能复用与LLM Wiki实践": ["技能复用", "技能复用与LLM Wiki", "技能复用与LLM Wiki实践"],
};

/** Four increasing-detail stages; the final item is exactly the supplied title. */
export function getForestTitleStages(title: string, keyTerms: readonly string[] = [], titleStages?: readonly string[]): string[] {
  if (Array.isArray(titleStages) && titleStages.length === 3
      && titleStages.every((stage) => typeof stage === "string" && stage.trim().length > 0)) {
    return [...titleStages.map((stage) => stage.trim()), title];
  }
  const authored = curatedTitleStages[title.trim()];
  if (authored) return [...authored, title];

  // Unknown courses only reuse an existing keyword that occurs in the title.
  // Repeating a stage is preferable to inventing a phrase or clipping a word.
  const cleanTitle = title.trim();
  const keyword = keyTerms.map((term) => term.trim()).find((term) => (
    term.length > 0 && cleanTitle.toLocaleLowerCase().includes(term.toLocaleLowerCase())
  )) ?? cleanTitle;
  const withoutAside = cleanTitle.replace(/\s*[（(][^（）()]*[）)]\s*$/u, "").trim();
  const phrase = withoutAside.toLocaleLowerCase().includes(keyword.toLocaleLowerCase())
    ? withoutAside : cleanTitle;
  return [keyword, keyword, phrase || cleanTitle, title];
}
