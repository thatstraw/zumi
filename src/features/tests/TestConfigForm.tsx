import { useState } from "react";
import { BookmarkPlus, ChevronDown, ChevronRight } from "lucide-react";
import { useApp, isTestActive } from "@/store/app";
import type { Direction, Protocol } from "@/lib/types";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Tip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

const NONE = "__none__";

function Field({ label, children, className, hint }: { label: string; children: React.ReactNode; className?: string; hint?: string }) {
  return (
    <div className={cn("flex min-w-0 flex-col gap-1", className)}>
      <Label title={hint}>{label}</Label>
      {children}
    </div>
  );
}

function num(v: string, fallback: number) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

export function ProfilePicker({ compact }: { compact?: boolean }) {
  const profiles = useApp((s) => s.profiles);
  const applyProfile = useApp((s) => s.applyProfile);
  const saveProfile = useApp((s) => s.saveProfile);
  const config = useApp((s) => s.config);
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const current = profiles.find((p) => p.config.host === config.host && p.config.port === config.port);
  return (
    <div className="flex items-end gap-1.5">
      <Field label="Server profile" className="flex-1">
        <Select value={current?.id ?? NONE} onValueChange={(id) => { const p = profiles.find((x) => x.id === id); if (p) applyProfile(p); }}>
          <SelectTrigger className={compact ? "h-7 text-xs" : undefined}>
            <SelectValue placeholder="No saved profiles" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={NONE} disabled>
              {profiles.length ? "Choose a profile…" : "No saved profiles"}
            </SelectItem>
            {profiles.map((p) => (
              <SelectItem key={p.id} value={p.id}>
                {p.name} <span className="num ml-1 text-muted-foreground">{p.config.host}:{p.config.port}</span>
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>
      <Tip label="Save current settings as a profile">
        <Button variant="outline" size={compact ? "icon-sm" : "icon"} onClick={() => { setName(current?.name ?? ""); setOpen(true); }} aria-label="Save profile">
          <BookmarkPlus />
        </Button>
      </Tip>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Save server profile</DialogTitle>
            <DialogDescription className="num">
              {config.host || "(no host)"}:{config.port} · {config.protocol.toUpperCase()} · {config.direction} · {config.parallel} streams · {config.durationS}s
            </DialogDescription>
          </DialogHeader>
          <Input autoFocus placeholder="e.g. Lab firewall" value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === "Enter" && name.trim() && (saveProfile(name.trim(), current?.name === name.trim() ? current.id : undefined), setOpen(false))} />
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
            <Button disabled={!name.trim()} onClick={() => { saveProfile(name.trim(), current?.name === name.trim() ? current.id : undefined); setOpen(false); }}>
              Save
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

export function TestConfigForm({ compact = false }: { compact?: boolean }) {
  const config = useApp((s) => s.config);
  const setConfig = useApp((s) => s.setConfig);
  const interfaces = useApp((s) => s.interfaces);
  const caps = useApp((s) => s.system?.iperf3);
  const test = useApp((s) => s.test);
  const disabled = isTestActive(test);
  const [more, setMore] = useState(!compact);
  const sz = compact ? "h-7 text-xs" : "";

  return (
    <fieldset disabled={disabled} className="space-y-2.5 disabled:opacity-70">
      <div className="grid grid-cols-[1fr_82px] gap-2">
        <Field label="Server">
          <Input className={sz} placeholder="hostname or IP" value={config.host} onChange={(e) => setConfig({ host: e.target.value })} spellCheck={false} autoCapitalize="off" />
        </Field>
        <Field label="Port">
          <Input className={cn("num", sz)} type="number" min={1} max={65535} value={config.port} onChange={(e) => setConfig({ port: num(e.target.value, 5201) })} />
        </Field>
      </div>
      <div className="flex flex-wrap gap-2">
        <Field label="Protocol">
          <ToggleGroup type="single" value={config.protocol} onValueChange={(v) => v && setConfig({ protocol: v as Protocol })}>
            <ToggleGroupItem value="tcp">TCP</ToggleGroupItem>
            <ToggleGroupItem value="udp">UDP</ToggleGroupItem>
          </ToggleGroup>
        </Field>
        <Field label="Direction">
          <ToggleGroup type="single" value={config.direction} onValueChange={(v) => v && setConfig({ direction: v as Direction })}>
            <Tip label="Client sends (TX from this host)"><ToggleGroupItem value="upload">Upload</ToggleGroupItem></Tip>
            <Tip label="Server sends (-R, RX on this host)"><ToggleGroupItem value="download">Download</ToggleGroupItem></Tip>
            <Tip label={caps && !caps.bidir ? "Not supported by installed iperf3" : "Both directions (--bidir)"}>
              <ToggleGroupItem value="bidir" disabled={caps ? !caps.bidir : false}>Bidir</ToggleGroupItem>
            </Tip>
          </ToggleGroup>
        </Field>
      </div>
      <div className="grid grid-cols-3 gap-2">
        <Field label="Duration (s)">
          <Input className={cn("num", sz)} type="number" min={1} max={86400} value={config.durationS} onChange={(e) => setConfig({ durationS: num(e.target.value, 10) })} />
        </Field>
        <Field label="Streams (-P)">
          <Input className={cn("num", sz)} type="number" min={1} max={128} value={config.parallel} onChange={(e) => setConfig({ parallel: num(e.target.value, 1) })} />
        </Field>
        <Field label={config.protocol === "udp" ? "Bitrate (-b)" : "Rate cap"} hint="iperf3 syntax: 100M, 1G, 0 = unlimited">
          <Input className={cn("num", sz)} placeholder={config.protocol === "udp" ? "e.g. 500M" : "unlimited"} value={config.bitrate ?? ""} onChange={(e) => setConfig({ bitrate: e.target.value })} spellCheck={false} />
        </Field>
      </div>
      <button type="button" onClick={() => setMore(!more)} className="flex items-center gap-1 text-[11px] font-medium text-muted-foreground hover:text-foreground">
        {more ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />} Advanced
      </button>
      {more && (
        <div className="grid grid-cols-2 gap-2">
          <Field label="Bind address (-B)" hint="Local source IP">
            <Input className={cn("num", sz)} placeholder="any" value={config.bindAddress ?? ""} onChange={(e) => setConfig({ bindAddress: e.target.value })} spellCheck={false} />
          </Field>
          <Field label="Bind device" hint="--bind-dev (SO_BINDTODEVICE)">
            <Select value={config.bindDevice || NONE} onValueChange={(v) => setConfig({ bindDevice: v === NONE ? "" : v })} disabled={caps ? !caps.bindDev : false}>
              <SelectTrigger className={sz}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={NONE}>routing table</SelectItem>
                {interfaces.filter((i) => i.kind !== "loopback").map((i) => (
                  <SelectItem key={i.name} value={i.name}>{i.name}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field label="Report interval (s)">
            <Input className={cn("num", sz)} type="number" step={0.5} min={0.1} max={60} value={config.intervalS} onChange={(e) => setConfig({ intervalS: num(e.target.value, 1) })} />
          </Field>
          <Field label="Omit first (s)" hint="-O: skip TCP slow-start">
            <Input className={cn("num", sz)} type="number" min={0} max={600} value={config.omitS ?? 0} onChange={(e) => setConfig({ omitS: num(e.target.value, 0) })} />
          </Field>
          <Field label="Connect timeout (ms)">
            <Input className={cn("num", sz)} type="number" min={100} max={120000} value={config.connectTimeoutMs ?? 5000} onChange={(e) => setConfig({ connectTimeoutMs: num(e.target.value, 5000) })} />
          </Field>
        </div>
      )}
    </fieldset>
  );
}
