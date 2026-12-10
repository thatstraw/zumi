import { useState } from "react";
import { api, errorMessage, type ConnectionProfile } from "@/lib/api";
import { isTestActive, useApp } from "@/store/app";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";

const bondChoices: Record<string, string[]> = {
  mode: ["balance-rr", "active-backup", "balance-xor", "broadcast", "802.3ad", "balance-tlb", "balance-alb"],
  xmit_hash_policy: ["layer2", "layer2+3", "layer3+4", "encap2+3", "encap3+4", "vlan+srcmac"],
  lacp_rate: ["slow", "fast"],
  lacp_active: ["off", "on"],
  ad_select: ["stable", "bandwidth", "count"],
  fail_over_mac: ["none", "active", "follow"],
};
const bondSuggestions = [...Object.keys(bondChoices), "miimon", "updelay", "downdelay", "min_links", "primary", "arp_interval", "arp_ip_target"];

type Field = { label: string; choices?: string[]; placeholder?: string };
const fields: Record<string, Field> = {
  "connection.autoconnect": { label: "Connect automatically", choices: ["yes", "no"] },
  "802-3-ethernet.mtu": { label: "MTU (0 for automatic)" },
  "802-11-wireless.mtu": { label: "MTU (0 for automatic)" },
  "ipv4.method": { label: "Method", choices: ["auto", "manual", "link-local", "shared", "disabled"] },
  "ipv4.addresses": { label: "Addresses", placeholder: "192.0.2.10/24" },
  "ipv4.gateway": { label: "Gateway", placeholder: "192.0.2.1" },
  "ipv4.dns": { label: "DNS servers", placeholder: "192.0.2.53" },
  "ipv6.method": { label: "Method", choices: ["auto", "manual", "dhcp", "link-local", "shared", "disabled", "ignore"] },
  "ipv6.addresses": { label: "Addresses", placeholder: "2001:db8::10/64" },
  "ipv6.gateway": { label: "Gateway", placeholder: "2001:db8::1" },
  "ipv6.dns": { label: "DNS servers", placeholder: "2001:db8::53" },
};

function FieldInput({ field, value, change }: { field: Field; value: string; change: (value: string) => void }) {
  return (
    <label className="grid gap-1 text-xs">
      {field.label}
      {field.choices ? (
        <select className="h-8 rounded-md border bg-background px-2 text-sm" value={value} onChange={(e) => change(e.target.value)}>
          {!field.choices.includes(value) && <option value={value}>{value || "Select a value"}</option>}
          {field.choices.map((choice) => <option key={choice} value={choice}>{choice}</option>)}
        </select>
      ) : <Input value={value} placeholder={field.placeholder} onChange={(e) => change(e.target.value)} />}
    </label>
  );
}

type Values = Record<string, string>;

function sameValues(a: Values, b: Values) {
  return Object.keys(a).length === Object.keys(b).length && Object.entries(a).every(([key, value]) => b[key] === value);
}

export function ConnectionEditor({ ifname }: { ifname: string }) {
  const [open, setOpen] = useState(false);
  const [original, setOriginal] = useState<ConnectionProfile | null>(null);
  const [settings, setSettings] = useState<Values>({});
  const [bond, setBond] = useState<Values>({});
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const recording = useApp((s) => s.recording.active);
  const testing = useApp((s) => isTestActive(s.test));
  const refresh = useApp((s) => s.refreshInterfaces);
  const listId = `bond-options-${ifname}`;

  async function show(next: boolean) {
    if (busy) return;
    setOpen(next);
    if (!next) return;
    setOriginal(null);
    setName("");
    setError("");
    setBusy(true);
    try {
      const profile = await api.getConnectionProfile(ifname);
      setOriginal(profile);
      setSettings(profile.settings);
      setBond(profile.options ?? {});
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  async function apply() {
    if (!original || busy || recording || testing) return;
    setBusy(true);
    setError("");
    try {
      await api.applyConnectionProfile(ifname, original, settings, original.options ? bond : null);
      setOpen(false);
      await refresh();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  function renderFields(keys: string[]) {
    return keys.map((key) => (
      <FieldInput key={key} field={fields[key]} value={settings[key]} change={(value) => setSettings({ ...settings, [key]: value })} />
    ));
  }

  const changed = original && (!sameValues(original.settings, settings) || !sameValues(original.options ?? {}, bond));
  const newName = name.trim();
  const canAdd = /^[a-z][a-z0-9_]*$/.test(newName) && !Object.hasOwn(bond, newName);

  return (
    <Dialog open={open} onOpenChange={show}>
      <DialogTrigger asChild><Button variant="outline" size="sm">Edit connection</Button></DialogTrigger>
      <DialogContent className="max-h-[90vh] max-w-xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Edit {ifname}</DialogTitle>
          <DialogDescription>Save changes to the active NetworkManager profile. Reconnecting may briefly interrupt traffic on this interface.</DialogDescription>
        </DialogHeader>
        {busy && <p role="status" className="text-sm">{original ? "Saving and reconnecting…" : "Loading connection settings…"}</p>}
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        {original && (
          <fieldset disabled={busy} className="grid min-w-0 gap-4">
            <div className="grid gap-3 sm:grid-cols-2">
              {renderFields(Object.keys(settings).filter((key) => !key.startsWith("ipv")))}
            </div>
            {["ipv4", "ipv6"].map((family) => {
              const keys = Object.keys(fields).filter((key) => key.startsWith(family) && Object.hasOwn(settings, key));
              return keys.length > 0 && (
                <fieldset key={family} className="grid gap-3 rounded-md border p-3 sm:grid-cols-2">
                  <legend className="px-1 text-sm font-medium">{family === "ipv4" ? "IPv4" : "IPv6"}</legend>
                  {renderFields(keys)}
                </fieldset>
              );
            })}
            {Object.hasOwn(settings, "ipv4.addresses") && (
              <p className="text-xs text-muted-foreground">Use CIDR notation for addresses. Separate multiple addresses or DNS servers with commas.</p>
            )}
            {original.options && (
              <fieldset className="grid gap-2 rounded-md border p-3">
                <legend className="px-1 text-sm font-medium">Bond options</legend>
                {Object.entries(bond).map(([key, value]) => (
                  <div key={key} className="grid grid-cols-[1fr_auto] items-end gap-2">
                    <FieldInput field={{ label: key, choices: Object.hasOwn(bondChoices, key) ? bondChoices[key] : undefined }} value={value} change={(next) => setBond({ ...bond, [key]: next })} />
                    {key !== "mode" && <Button type="button" size="sm" variant="ghost" aria-label={`Remove ${key}`} onClick={() => {
                      setBond(Object.fromEntries(Object.entries(bond).filter(([name]) => name !== key)));
                    }}>Remove</Button>}
                  </div>
                ))}
                <div className="flex items-end gap-2">
                  <label className="grid flex-1 gap-1 text-xs">
                    Option name
                    <Input list={listId} value={name} onChange={(e) => setName(e.target.value)} />
                  </label>
                  <datalist id={listId}>{bondSuggestions.filter((key) => !Object.hasOwn(bond, key)).map((key) => <option key={key} value={key} />)}</datalist>
                  <Button size="sm" variant="outline" disabled={!canAdd} onClick={() => {
                    setBond({ ...bond, [newName]: Object.hasOwn(bondChoices, newName) ? bondChoices[newName][0] : "" });
                    setName("");
                  }}>Add option</Button>
                </div>
              </fieldset>
            )}
          </fieldset>
        )}
        {(recording || testing) && <p className="text-xs text-muted-foreground">Finish the current test or recording before reconnecting.</p>}
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={() => setOpen(false)}>Cancel</Button>
          <Button disabled={busy || !changed || recording || !!testing || Object.values(bond).some((value) => !value.trim())} onClick={apply}>Save and reconnect</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
