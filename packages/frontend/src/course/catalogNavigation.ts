/** Resolve the course's parent list even after a refresh or a direct link. */
export async function loadCourseCatalogPath(courseId: string): Promise<string> {
  try {
    const response = await fetch("/api/courses/catalog", { cache: "no-store" });
    if (!response.ok) return "/";
    const payload: unknown = await response.json();
    if (!isRecord(payload) || !isRecord(payload.catalog) || !Array.isArray(payload.catalog.groups)) {
      return "/";
    }
    const group = payload.catalog.groups.find((item: unknown) =>
      isRecord(item)
      && typeof item.id === "string"
      && item.id.trim()
      && Array.isArray(item.course_ids)
      && item.course_ids.includes(courseId),
    );
    return group ? `/catalog/groups/${encodeURIComponent(group.id)}` : "/";
  } catch {
    // Catalogue availability must not prevent opening a readable course.
    return "/";
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
