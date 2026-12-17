import { FileText, BookOpen } from "lucide-react";
import { useLocation, useNavigate } from "react-router-dom";

export function BottomNav() {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const isQuotes = pathname === "/";
  const isCatalog = pathname.startsWith("/my-catalog");

  return (
    <nav className="fixed bottom-0 left-0 right-0 z-30 border-t border-vela-border bg-vela-bg/95 backdrop-blur-md">
      <div className="vela-container flex h-[64px] items-center justify-around px-4 safe-bottom">
        <button
          type="button"
          onClick={() => navigate("/")}
          className={`flex min-h-[48px] min-w-[96px] flex-col items-center justify-center gap-1 rounded-xl transition-colors ${
            isQuotes ? "text-vela-accent" : "text-vela-muted hover:text-white"
          }`}
        >
          <FileText className="h-5 w-5" strokeWidth={2} />
          <span className="text-[11px] font-medium">Quotes</span>
        </button>

        <button
          type="button"
          onClick={() => navigate("/my-catalog")}
          className={`flex min-h-[48px] min-w-[96px] flex-col items-center justify-center gap-1 rounded-xl transition-colors ${
            isCatalog ? "text-vela-accent" : "text-vela-muted hover:text-white"
          }`}
        >
          <BookOpen className="h-5 w-5" strokeWidth={2} />
          <span className="text-[11px] font-medium">My Catalog</span>
        </button>
      </div>
    </nav>
  );
}
