import { useCallback, useEffect, useRef, useState } from "react";
import type { Course, FormalSection } from "../types";

type HomeOverlay =
  | { kind: "filter" }
  | { kind: "course"; course: Course }
  | { kind: "section"; section: FormalSection };

// 同一文档内前进、后退恢复原班级。刷新和外部直链仍交给 CourseDetailPage。
export function readHomeOverlay(): HomeOverlay | null {
  const entry = window.history.state;
  if (!entry || entry.homeDocument !== performance.timeOrigin) return null;
  const overlay: HomeOverlay | undefined = entry.overlay;
  if (!overlay) return null;
  if (overlay.kind === "filter") return window.location.pathname === "/" ? overlay : null;
  const id = overlay.kind === "course" ? overlay.course.id : overlay.section.id;
  return window.location.pathname === `/course/${id}` ? overlay : null;
}

export function useHomeOverlay() {
  const [overlay, setOverlay] = useState(readHomeOverlay);
  const closing = useRef(false);
  useEffect(() => {
    const restore = () => {
      closing.current = false;
      setOverlay(readHomeOverlay());
    };
    window.addEventListener("popstate", restore);
    return () => window.removeEventListener("popstate", restore);
  }, []);

  const open = useCallback((next: HomeOverlay) => {
    if (closing.current || readHomeOverlay()) return;
    const url = next.kind === "filter" ? window.location.href
      : `/course/${next.kind === "course" ? next.course.id : next.section.id}`;
    window.history.pushState({ homeDocument: performance.timeOrigin, overlay: next }, "", url);
    setOverlay(next);
  }, []);

  const close = useCallback(() => {
    if (closing.current || !readHomeOverlay()) return;
    closing.current = true;
    window.history.back();
  }, []);

  return { overlay, open, close };
}
