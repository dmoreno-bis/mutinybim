/** @jest-environment node */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { asElementId } from "@permitzip/bim-kernel";
import { createApp } from "../src/app";
import { available, DAY, MINUTE } from "../src/booking-times";
import { defaults, blankBrand } from "../src/booking-contract";
import { googleCalendar } from "../src/booking-google";
import { readLinkKeys } from "../src/linked-hosts";
import { z } from "zod";

const utc = Date.parse("2027-01-11T00:00:00Z");
const at = (hour: number) => utc + hour * 60 * MINUTE;

test("boundaries, buffers, holidays, daily limit, working hours and lead time", () => {
  const rule = { ...defaults, zone: "UTC", before: 15, after: 15, limit: 1, hours: [{ day: 1, from: 540, to: 720 }] };
  const options = available(rule, utc, utc, utc + DAY, [{ start: at(10), end: at(10.5) }]);
  expect(options).toEqual([at(9), at(11), at(11.5)]);
  expect(available(rule, at(9.1), utc, utc + DAY, [])).toEqual([at(11.5)]);
  expect(available({ ...rule, off: ["2027-01-11"] }, utc, utc, utc + DAY, [])).toEqual([]);
  expect(available(rule, utc, utc, utc + DAY, [{ start: at(8), end: at(9), own: true }])).toEqual([]);
  expect(
    available({ ...rule, minutes: 60, interval: 15 }, utc, utc, utc + DAY, [{ start: at(10.25), end: at(10.75) }]),
  ).toEqual([at(9), at(11)]);
});

test("spring-forward skips nonexistent starts and fall-back keeps both real instants", () => {
  const rule = { ...defaults, notice: 0, hours: [{ day: 0, from: 60, to: 240 }] };
  const spring = Date.parse("2027-03-14T00:00Z");
  const fall = Date.parse("2027-11-07T00:00Z");
  expect(available(rule, spring, spring, spring + DAY, [])).toHaveLength(4);
  expect(available(rule, fall, fall, fall + DAY, [])).toHaveLength(8);
});

test("Google free/busy errors never become free time", async () => {
  const provider = googleCalendar(
    "https://example.test",
    async () => Response.json({ calendars: { primary: { errors: [{ reason: "notFound" }], busy: [] } } }),
    { ...process.env, MUTINYBIM_GOOGLE_CALENDAR_ID: "client", MUTINYBIM_GOOGLE_CALENDAR_SECRET: "test" },
  );
  await expect(provider!.busy("test", utc, utc + DAY)).rejects.toThrow();
});

test("hosted booking checks OAuth, organization, live revisions, double submits, lobbies and revocation", async () => {
  const dataDir = await mkdtemp(path.join(tmpdir(), "mutiny-booking-"));
  const config = {
    host: "127.0.0.1",
    port: 0,
    origin: "http://127.0.0.1:9991",
    dataDir,
    modelLimit: 3,
    signupOpen: true,
    providers: [],
    quote: null,
    secure: false,
  };
  const events: { location: string; summary: string }[] = [];
  const event = z.looseObject({
    id: z.string(),
    location: z.string(),
    summary: z.string(),
    attendees: z.array(z.looseObject({ email: z.string() })),
  });
  let blocked: number | null = null;
  const google = googleCalendar(
    config.origin,
    async (url, init) => {
      if (url.endsWith("/token"))
        return Response.json({
          access_token: "test",
          refresh_token: "private",
          scope: "https://www.googleapis.com/auth/calendar.freebusy https://www.googleapis.com/auth/calendar.events.owned",
        });
      if (url.endsWith("/freeBusy"))
        return Response.json({
          calendars: {
            primary: {
              busy: blocked
                ? [{ start: new Date(blocked).toISOString(), end: new Date(blocked + MINUTE).toISOString() }]
                : [],
            },
          },
        });
      if (!url.endsWith("events?sendUpdates=all")) throw Error("Unexpected Google endpoint");
      const body = event.parse(JSON.parse(String(init?.body)));
      events.push(body);
      return Response.json({ status: "confirmed", id: body.id });
    },
    { ...process.env, MUTINYBIM_GOOGLE_CALENDAR_ID: "client", MUTINYBIM_GOOGLE_CALENDAR_SECRET: "test" },
  );
  const app = createApp(config, {
    editor: false,
    calendar: google,
    linkKeys: readLinkKeys({ ...process.env, MUTINYBIM_WEB_LINK_KEY: "x".repeat(40) }),
  });
  try {
    await app.listen();
    const a = app.server.address();
    if (!a || typeof a === "string") throw Error("No address");
    const base = "http://127.0.0.1:" + a.port;
    const send = (body: unknown, cookie = "", origin = config.origin) =>
      fetch(base + "/api/booking", {
        method: "POST",
        headers: { cookie, origin, "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    const form = (url: string, body: Record<string, string>, cookie = "") =>
      fetch(base + url, {
        method: "POST",
        headers: { cookie, origin: config.origin },
        redirect: "manual",
        body: new URLSearchParams(body),
      });
    const signup = async (name: string) =>
      (await form("/signup", { name, email: name + "@example.test", password: "correct-horse" })).headers
        .get("set-cookie")
        ?.match(/mutinybim_session=[^;]+/)?.[0] ?? "";
    const owner = await signup("avery"),
      guest = await signup("blair");
    const user = await app.db.userByEmail("avery@example.test");
    expect(user).toBeTruthy();
    const model =
      (await form("/models", { name: "Test building", start: "blank" }, owner)).headers
        .get("location")
        ?.match(/\/m\/([a-z0-9-]+)/)?.[1] ?? "";
    expect(model).toBeTruthy();
    const make = { action: "create", model, team: "", title: "RFP", duration: null, preview: true };
    expect((await send(make)).status).toBe(401);
    expect((await send(make, guest)).status).toBe(404);
    expect((await send(make, owner, "https://other.example")).status).toBe(403);
    expect((await send(make, owner)).status).toBe(503);
    const { redirect } = z.object({ redirect: z.url() }).parse(await (await send({ action: "connect" }, owner)).json());
    const state = new URL(redirect).searchParams.get("state");
    const callback = async (cookie: string) =>
      (
        await fetch(base + "/meet/google/callback?code=fixture&state=" + state, { headers: { cookie }, redirect: "manual" })
      ).headers.get("location");
    expect(await callback(guest)).toContain("failed");
    expect(await callback(owner)).toContain("connected");
    expect(await callback(owner)).toContain("failed");
    await app.db.confirmEmail(user!.id, user!.email);
    await form("/organizations", { action: "create", name: "Design team" }, owner);
    const team = (await app.db.organizations.read(user!.id)).groups[0]!.id;
    const settings = {
      action: "save",
      team,
      brand: { ...blankBrand, name: "Studio" },
      schedule: { ...defaults, minutes: 15 },
    };
    expect((await send(settings, guest)).status).toBe(404);
    expect((await send(settings, owner)).status).toBe(200);
    const { id, url } = z.object({ id: z.uuid(), url: z.url() }).parse(await (await send({ ...make, team }, owner)).json());
    const key = new URL(url).hash.slice(1);
    const info = () => send({ action: "info", key }).then((r) => r.json());
    expect(await info()).toMatchObject({ brand: { name: "Studio" }, minutes: 15, revision: 0 });
    const scene = () => send({ action: "scene", key });
    expect((await scene()).status).toBe(200);
    const { main } = await app.models.host(model);
    const edit = await main.sequencer.submit({
      actor: { id: user!.id, name: "Avery", kind: "human" },
      baseRevision: 0,
      idempotencyKey: "wall",
      command: {
        type: "create_element",
        elementId: asElementId("wall-1"),
        kind: "wall",
        levelId: "level-1",
        size: { thicknessMm: 200 },
        placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 4000, y: 0 } },
      },
    });
    expect(edit.status).toBe("committed");
    expect(await info()).toMatchObject({ revision: 1 });
    expect(await (await scene()).text()).toContain("wall-1");
    const slots = async () =>
      z.object({ times: z.array(z.number()) }).parse(await (await send({ action: "slots", week: 0, key })).json()).times;
    const times = await slots();
    expect(times.length).toBeGreaterThan(1);
    blocked = times[0]!;
    const reserve = (time: number) => send({ action: "reserve", time, key, name: "Sam", email: "sam@example.test" });
    expect((await reserve(blocked)).status).toBe(409);
    const time = times[1]!;
    expect((await Promise.all([reserve(time), reserve(time)])).map((r) => r.status).sort()).toEqual([200, 409]);
    expect(events).toHaveLength(1);
    expect(await slots()).not.toContain(time);
    const ticket = new URL(events[0]!.location).hash.slice(1);
    expect((await send({ action: "lobby", key })).status).toBe(404);
    expect(await (await send({ action: "lobby", key: ticket })).json()).toMatchObject({
      start: time,
      host: null,
      minutes: 15,
    });
    expect((await send({ action: "join", key: ticket, name: "Sam" })).status).toBe(409);
    expect((await send({ action: "revoke", id }, guest)).status).toBe(404);
    expect((await send({ action: "revoke", id }, owner)).status).toBe(200);
    expect((await scene()).status).toBe(404);
    expect((await send({ action: "lobby", key: ticket })).status).toBe(404);
    expect((await send({ action: "disconnect" }, owner)).status).toBe(200);
    expect((await send(make, owner)).status).toBe(503);
  } finally {
    await app.close();
    await rm(dataDir, { recursive: true, force: true });
  }
}, 90000);
