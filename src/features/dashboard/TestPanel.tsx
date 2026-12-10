import { CircleDot, Play, Square } from "lucide-react";
import { useApp, isTestActive } from "@/store/app";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";
import { ProfilePicker, TestConfigForm } from "@/features/tests/TestConfigForm";
import { FinalResults, LiveStats, StatusBadge, TestError, TestProgress } from "@/features/tests/TestStatus";
import { TestVsInterface } from "@/features/tests/TestVsInterface";
import { shareMembers } from "@/lib/distribution";

/** Compact iPerf3 control rail on the dashboard. */
export function TestPanel() {
  const test = useApp((s) => s.test);
  const busy = useApp((s) => s.busy.test);
  const startTest = useApp((s) => s.startTest);
  const stopTest = useApp((s) => s.stopTest);
  const prefs = useApp((s) => s.prefs);
  const setPrefs = useApp((s) => s.setPrefs);
  const selected = useApp((s) => s.selected);
  const caps = useApp((s) => s.system?.iperf3);
  const system = useApp((s) => s.system);
  const recording = useApp((s) => s.recording);
  const active = isTestActive(test);
  const samples = useApp((s) => s.samples);
  const meta = useApp((s) => s.meta);
  const members = shareMembers(selected, meta).members;

  return (
    <Card>
      <CardHeader>
        <CardTitle>iPerf3 test</CardTitle>
        {test && <StatusBadge status={test.status} />}
      </CardHeader>
      <CardContent className="space-y-3">
        <ProfilePicker compact />
        <TestConfigForm compact />
        <div className="flex items-center justify-between">
          <Label className="text-xs">
            <CircleDot className="size-3.5" /> Record session
          </Label>
          <Switch checked={prefs.recordTests} onCheckedChange={(v) => setPrefs({ recordTests: v })} disabled={active} />
        </div>
        {active ? (
          <Button variant="destructive" className="w-full" onClick={() => stopTest()} disabled={test?.status === "stopping"}>
            <Square /> {test?.status === "stopping" ? "Stopping…" : "Stop test"}
          </Button>
        ) : (
          <Button className="w-full" onClick={() => startTest()} disabled={busy || (system != null && !caps)}>
            <Play /> {busy ? "Measuring baseline…" : "Start test"}
          </Button>
        )}
        <p className="text-[11px] leading-snug text-muted-foreground">
          {system && !caps
            ? "iperf3 is not installed. See Settings for installation steps."
            : selected.length
              ? `Monitors ${selected.join(", ")} on the same timeline${prefs.recordTests && !recording.active ? " and saves a session when the test ends" : ""}.`
              : "Select interfaces to watch the test traffic on."}
        </p>
        {test && (
          <>
            <Separator />
            <TestProgress test={test} />
            <LiveStats test={test} />
            <TestError test={test} />
            {test.end && <FinalResults end={test.end} test={test} />}
            {test.intervals.length > 0 && (
              <div>
                <div className="mb-1 text-[10px] font-medium tracking-wider text-muted-foreground uppercase">Test vs interface throughput</div>
                <TestVsInterface intervals={test.intervals} samples={samples} members={members} direction={test.config.direction} unit={prefs.unit} compact />
              </div>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}
