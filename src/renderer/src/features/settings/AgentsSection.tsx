/**
 * Settings, Command line and agents (docs/ux/pages/settings.md, section 5),
 * ported from Mesh UI's features/account/CliAgents.tsx. Settings rows in one
 * card: the access levels for the command line and MCP agents
 * (`app.access.set`, saved in settings.json and checked by the engine: Off,
 * Read only, Changes, Full access; docs/architecture/security.md), then the
 * two switches both surfaces share, **Reveal secrets** and **Allow camera
 * images** (both off by default, at every level), then Install CLI (disabled
 * until installers land in M6) and the setup lines to copy
 * (docs/architecture/cli-and-mcp.md, Setup snippets). Under it, this week's
 * CLI and agent commands from the audit log (`app.audit.list`), as the
 * mockup's table. A surface that is off shows no setup lines.
 */
import { Terminal } from "lucide-react";
import type { ReactNode } from "react";

import { useQuery } from "~/app/useCommand";
import { Button } from "~/components/ui/button";
import { Card, Empty } from "~/components/ui/card";
import { Status } from "~/components/ui/status";
import { Switch } from "~/components/ui/switch";
import { cn } from "~/lib/utils";
import type { AuditList } from "../../../../core/audit";
import { formatRelative } from "../../../../core/format";
import type { AccessLevel, AppSettings } from "../../../../core/model";
import { ACCESS_DETAIL, ACCESS_OPTIONS, auditResult, auditSummary, CLI_EXAMPLE, LATER, MCP_ADD, MCP_DEMO } from "./logic";
import { ChoiceSelect, CodeLine, Footnote, Group, Row, useSettingsWrite } from "./parts";

const SURFACE = {
  cli: { title: "Command line access", lead: "What cam-ui run may do.", setting: "cliAccess" },
  mcp: { title: "MCP access", lead: "What AI agents may do through cam-ui mcp.", setting: "mcpAccess" },
} as const;

/** Latest commands listed in the table. */
const SHOWN = 20;

/** The row's description: what the surface is, then what its level allows. */
const accessDetail = (surface: keyof typeof SURFACE, settings: AppSettings | undefined): string => {
  const level = settings?.[SURFACE[surface].setting];
  return level ? `${SURFACE[surface].lead} ${ACCESS_DETAIL[level]}` : SURFACE[surface].lead;
};

/** The access level dropdown for the command line or MCP agents. */
function AccessSelect({ surface, settings }: { surface: keyof typeof SURFACE; settings: AppSettings | undefined }) {
  const { title, setting } = SURFACE[surface];
  const write = useSettingsWrite<{ cli?: AccessLevel; mcp?: AccessLevel }>("app.access.set", `Couldn't change ${title.toLowerCase()}`);
  const level = settings?.[setting];
  return (
    <ChoiceSelect<AccessLevel>
      aria-label={title}
      value={level}
      options={ACCESS_OPTIONS}
      disabled={write.running}
      onValueChange={(next) => {
        if (next === level) return;
        void write.run({ [surface]: next }, `${title}: ${ACCESS_OPTIONS.find((o) => o.value === next)?.label ?? next}`);
      }}
    />
  );
}

/** A switch both surfaces share (Reveal secrets, Allow camera images). */
function ShareSwitch({ label, field, on }: { label: string; field: "secrets" | "images"; on: boolean | undefined }) {
  const write = useSettingsWrite<{ secrets?: boolean; images?: boolean }>("app.access.set", `Couldn't change ${label}`);
  return (
    <Switch
      checked={on}
      aria-label={label}
      disabled={on === undefined || write.running}
      onCheckedChange={(next) => void write.run({ [field]: next }, `${label} turned ${next ? "on" : "off"}`)}
    />
  );
}

function AuditTable({ audit, now }: { audit: AuditList | undefined; now: number }) {
  const entries = audit?.entries.slice(0, SHOWN) ?? [];
  return (
    <Card className={cn(!audit && "opacity-40")}>
      {entries.length === 0 ? (
        <Empty>{audit ? "Commands run with cam-ui or by an AI agent show here." : "-"}</Empty>
      ) : (
        <div className="max-h-80 overflow-y-auto">
          <table className="w-full border-collapse text-[13px]">
            <thead>
              <tr className="border-border border-b text-left text-muted-foreground text-xs">
                <th className="px-4 py-2 font-normal">When</th>
                <th className="px-4 py-2 font-normal">Surface</th>
                <th className="px-4 py-2 font-normal">Command</th>
                <th className="px-4 py-2 font-normal">Result</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border/50">
              {entries.map((e, i) => {
                const result = auditResult(e);
                return (
                  <tr key={`${e.at}-${e.id}-${i}`}>
                    <td className="px-4 py-2 text-muted-foreground tabular-nums">{formatRelative(e.at, now)}</td>
                    <td className="px-4 py-2" title={e.surface === "mcp" ? "Run by an AI agent over MCP" : "Run from the command line"}>
                      {e.surface === "mcp" ? "MCP" : "CLI"}
                    </td>
                    <td className="max-w-0 truncate px-4 py-2 font-mono text-xs" title={e.id}>
                      {e.id}
                    </td>
                    <td className="px-4 py-2">
                      <Status tone={result.tone}>{result.label}</Status>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

export function AgentsSection({ id }: { id?: string }) {
  const settings = useQuery<AppSettings>("app.settings.get");
  const audit = useQuery<AuditList>("app.audit.list", { limit: SHOWN }, { poll: true });
  const now = audit.fetchedAt ?? Date.now();
  const s = settings.data;
  const showCli = s?.cliAccess !== "off";
  const showMcp = s?.mcpAccess !== "off";

  return (
    <div id={id} className="flex flex-col gap-3">
      <Group
        title="Command line and agents"
        description={audit.data ? auditSummary(audit.data) : "-"}
        note={
          <>
            Everything in this window is also a command. Agents never see your sign-in or camera keys, can never change their own access, and commands that stop a camera
            watching or cannot be undone only run with <span className="font-mono">--confirm</span>.
          </>
        }
      >
        <Row title="Command line access" description={accessDetail("cli", s)} control={<AccessSelect surface="cli" settings={s} />} />
        <Row title="MCP access" description={accessDetail("mcp", s)} control={<AccessSelect surface="mcp" settings={s} />} />
        <Row
          title="Reveal secrets"
          description="Lets the command line and agents run commands that show a secret. Off at every access level until you turn it on."
          control={<ShareSwitch label="Reveal secrets" field="secrets" on={s?.revealSecrets} />}
        />
        <Row
          title="Allow camera images"
          description="Lets the command line and agents take snapshots, get event thumbnails and save clips. Off at every access level until you turn it on."
          control={<ShareSwitch label="Allow camera images" field="images" on={s?.allowImages} />}
        />
        <Row
          title="Install command line"
          description={
            <>
              Puts <span className="font-mono">cam-ui</span> on your PATH
            </>
          }
          control={
            <span title={LATER("M6", "Installing the command line")} className="inline-flex">
              <Button size="sm" variant="outline" disabled>
                <Terminal />
                Install CLI
              </Button>
            </span>
          }
        />
        <Row title="Add to an agent" description={showCli || showMcp ? "Copy a line into a terminal" : "Both surfaces are off"}>
          {(showCli || showMcp) && (
            <div className="grid gap-4 md:grid-cols-2">
              {showCli && (
                <Labelled label="Run a command">
                  <CodeLine text={CLI_EXAMPLE} label="the command line example" />
                </Labelled>
              )}
              {showMcp && (
                <Labelled label="Add MCP server">
                  {MCP_ADD.map((m) => (
                    <CodeLine key={m.agent} text={m.text} label={`the ${m.agent} MCP command`} />
                  ))}
                  <CodeLine text={MCP_DEMO} label="the demo MCP command" />
                </Labelled>
              )}
            </div>
          )}
        </Row>
      </Group>
      <AuditTable audit={audit.data} now={now} />
      <Footnote>This week's commands from the command line and agents, newest first. Never their results.</Footnote>
    </div>
  );
}

function Labelled({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div className="font-medium text-xs">{label}</div>
      {children}
    </div>
  );
}
