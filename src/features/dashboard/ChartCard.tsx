import type { ReactNode } from "react";
import { Download, ImageIcon, FileCode2 } from "lucide-react";
import { Card, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";

interface Props {
  title: ReactNode;
  summary?: ReactNode;
  actions?: ReactNode;
  onExport?: (format: "png" | "svg") => void;
  className?: string;
  bodyClassName?: string;
  children: ReactNode;
}

/** Card pattern shared by every chart: title, monospace summary, actions, then the plot. */
export function ChartCard({ title, summary, actions, onExport, className, bodyClassName, children }: Props) {
  return (
    <Card className={cn("min-h-0", className)}>
      <CardHeader className="gap-2.5">
        <CardTitle className="shrink-0">{title}</CardTitle>
        {summary && <div className="num min-w-0 flex-1 truncate text-[11px] text-muted-foreground">{summary}</div>}
        <div className="ml-auto flex shrink-0 items-center gap-1">
          {actions}
          {onExport && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon-sm" aria-label="Export chart">
                  <Download />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent>
                <DropdownMenuLabel>Export chart</DropdownMenuLabel>
                <DropdownMenuItem onSelect={() => onExport("png")}>
                  <ImageIcon /> PNG (2× resolution)
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => onExport("svg")}>
                  <FileCode2 /> SVG (vector)
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
      </CardHeader>
      <div className={cn("min-h-0 flex-1 px-1.5 pt-1 pb-1.5", bodyClassName)}>{children}</div>
    </Card>
  );
}
