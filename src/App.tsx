import { lazy, Suspense } from "react";
import { BrowserRouter, Routes, Route, useLocation } from "react-router-dom";
import { HomePage } from "./components/HomePage";
import { readHomeOverlay } from "./hooks/useHomeOverlay";

const CourseDetailPage = lazy(() => import("./components/CourseDetailPage").then((m) => ({ default: m.CourseDetailPage })));
const RatingsPage = lazy(() => import("./components/RatingsPage").then((m) => ({ default: m.RatingsPage })));

function PageRoutes() {
  const location = useLocation();
  // 浏览器前进到首页打开的班级时，保留原列表、页码和滚动位置。
  const overlay = location.pathname.startsWith("/course/") && readHomeOverlay();
  return (
    <Routes location={overlay ? "/" : location}>
      <Route path="/" element={<HomePage />} />
      <Route path="/course/:id" element={<CourseDetailPage />} />
      <Route path="/ratings" element={<RatingsPage />} />
    </Routes>
  );
}

function App() {
  return (
    <BrowserRouter>
      <Suspense fallback={<div className="min-h-screen bg-page" />}>
        <PageRoutes />
      </Suspense>
    </BrowserRouter>
  );
}

export default App;
