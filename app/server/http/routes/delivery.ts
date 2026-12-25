import { z } from "zod";
import { ALERT_EVENTS, CHANNEL_TYPES, SEVERITIES, type ChannelInfo } from "../../../shared/domain.ts";
import { AppError, notFound } from "../../errors.ts";
import { channelTypeInfo, channelTypes, editedConfig, parseChannelConfig, secretFields } from "../../notify/channels.ts";
import type { Services } from "../../services.ts";
import type { StoredChannel } from "../../store/store.ts";
import { route, type Route } from "../route.ts";
import { id } from "./system.ts";

export function deliveryRoutes({ store, dispatcher }: Services): Route[] {
  const tag = "Integrations";
  const visible = (c: StoredChannel): ChannelInfo => {
    const secrets = secretFields(c.type);
    return {
      id: c.id, name: c.name, type: c.type, enabled: c.enabled, createdAt: c.createdAt, lastOkAt: c.lastOkAt, lastError: c.lastError, waiting: store.waiting(c.id),
      config: Object.fromEntries(Object.entries(c.config).map(([k, v]) => [k, secrets.includes(k) ? "" : v])), secretsSet: secrets.filter((k) => c.config[k]),
    };
  };
  const channelBody = z.object({ name: z.string().trim().min(1).max(80), type: z.enum(CHANNEL_TYPES), enabled: z.boolean().default(true), config: z.record(z.string(), z.unknown()) });
  const nameFree = (name: string, own?: string) => {
    if (store.channels().some((c) => c.name === name && c.id !== own)) throw new AppError(409, "exists", `there is a channel ${name} already`);
  };
  const ruleBody = z.object({
    name: z.string().trim().min(1).max(80), enabled: z.boolean().default(true), connectionId: z.uuid().nullable().default(null), minSeverity: z.enum(SEVERITIES).default("WARN"),
    events: z.array(z.enum(ALERT_EVENTS)).min(1).default(["NEW", "ESCALATED", "REOPENED", "RECURRED"]), kinds: z.array(z.string().max(40)).default([]),
    targets: z.array(z.string().max(40)).default([]), includeAcked: z.boolean().default(false), channelIds: z.array(z.uuid()).min(1, "pick at least one channel"),
  });
  return [
    route({ method: "get", path: "/channel-types", role: "viewer", tag, summary: "Where messages can go, and what each needs", handle: () => [...channelTypes.values()].map(channelTypeInfo) }),
    route({ method: "get", path: "/channels", role: "viewer", tag, summary: "List channels; secrets are never sent back", handle: () => store.channels().map(visible) }),
    route({
      method: "post", path: "/channels", role: "admin", tag, summary: "Add a channel", body: channelBody,
      handle: ({ body, actor }) => {
        nameFree(body.name);
        const cid = store.saveChannel(null, { ...body, config: parseChannelConfig(body.type, body.config) });
        store.addAudit(actor.name, "channel added", null, `${body.name}, ${body.type}`);
        return visible(store.channel(cid)!);
      },
    }),
    route({
      method: "put", path: "/channels/:id", role: "admin", tag, summary: "Change a channel; an empty secret keeps the stored one (null removes it), but a new address asks for it again", params: id, body: channelBody.omit({ type: true }),
      handle: ({ params, body, actor }) => {
        const have = store.channel(params.id);
        if (!have) throw notFound("this channel");
        nameFree(body.name, have.id);
        store.saveChannel(params.id, { name: body.name, type: have.type, enabled: body.enabled, config: editedConfig(have.type, have.config, body.config) });
        store.dueNow(params.id);
        dispatcher.flush();
        store.addAudit(actor.name, "channel changed", null, body.name);
        return visible(store.channel(params.id)!);
      },
    }),
    route({
      method: "delete", path: "/channels/:id", role: "admin", tag, summary: "Remove a channel", params: id,
      handle: ({ params, actor }) => {
        const c = store.channel(params.id);
        if (!c) throw notFound("this channel");
        const users = [...store.alertRules(), ...store.schedules()].filter((x) => x.channelIds.includes(c.id)).map((x) => x.name);
        if (users.length) throw new AppError(409, "in_use", `${c.name} is used by ${users.join(", ")}`);
        store.deleteChannel(c.id);
        store.addAudit(actor.name, "channel removed", null, c.name);
      },
    }),
    route({
      method: "post", path: "/channels/:id/test", role: "admin", tag, summary: "Send a test message", params: id,
      handle: async ({ params, actor }) => {
        const c = store.channel(params.id);
        if (!c) throw notFound("this channel");
        const error = await dispatcher.test(c.id, { about: "test", title: "Test from the AWR Capacity Control Center", link: dispatcher.link("/integrations"), detail: `${actor.name} tested the channel ${c.name}. Alerts and reports will arrive here.` }, actor.name);
        if (error) throw new AppError(502, "delivery_failed", error);
      },
    }),
    route({ method: "get", path: "/alert-rules", role: "viewer", tag, summary: "Which alerts go to which channels", handle: () => store.alertRules() }),
    route({
      method: "post", path: "/alert-rules", role: "admin", tag, summary: "Add an alert rule", body: ruleBody,
      handle: ({ body, actor }) => {
        const rid = store.saveAlertRule(null, body);
        store.addAudit(actor.name, "alert rule added", body.connectionId, body.name);
        return store.alertRules().find((r) => r.id === rid);
      },
    }),
    route({
      method: "put", path: "/alert-rules/:id", role: "admin", tag, summary: "Change an alert rule", params: id, body: ruleBody,
      handle: ({ params, body, actor }) => {
        if (!store.alertRules().some((r) => r.id === params.id)) throw notFound("this rule");
        store.saveAlertRule(params.id, body);
        store.addAudit(actor.name, "alert rule changed", body.connectionId, body.name);
        return store.alertRules().find((r) => r.id === params.id);
      },
    }),
    route({
      method: "delete", path: "/alert-rules/:id", role: "admin", tag, summary: "Remove an alert rule", params: id,
      handle: ({ params, actor }) => {
        store.deleteAlertRule(params.id);
        store.addAudit(actor.name, "alert rule removed", null, params.id);
      },
    }),
    route({
      method: "get", path: "/deliveries", role: "viewer", tag, summary: "What was sent where, and what failed", query: z.object({ limit: z.coerce.number().int().min(1).max(500).default(100) }),
      handle: ({ query }) => store.deliveries(query.limit),
    }),
  ];
}
