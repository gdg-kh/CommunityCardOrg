import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

function extractFunction(source, name) {
  const re = new RegExp(`(^[ \\t]*)function ${name}\\([\\s\\S]*?\\n\\1\\}`, "m");
  const m = source.match(re);
  assert.ok(m, `missing function ${name}`);
  return m[0];
}

for (const file of ["2026/calendar.html", "2027/index.html"]) {
  test(`${file} escapes HTML, validates URLs/colors, and sanitizes ICS output`, async () => {
    const html = await readFile(file, "utf8");
    const escapeHtmlSrc = extractFunction(html, "escapeHtml");
    const formatSafeDescriptionSrc = extractFunction(html, "formatSafeDescription");
    const safeHttpUrlSrc = extractFunction(html, "safeHttpUrl");
    const safeHexColorSrc = extractFunction(html, "safeHexColor");
    const escapeIcsTextSrc = extractFunction(html, "escapeIcsText");

    const fn = new Function(`
      ${escapeHtmlSrc}
      ${formatSafeDescriptionSrc}
      ${safeHttpUrlSrc}
      ${safeHexColorSrc}
      ${escapeIcsTextSrc}
      return { escapeHtml, formatSafeDescription, safeHttpUrl, safeHexColor, escapeIcsText };
    `);
    const helpers = fn();

    assert.equal(helpers.escapeHtml('<img src=x onerror=alert(1)>'), "&lt;img src=x onerror=alert(1)&gt;");
    assert.equal(
      helpers.formatSafeDescription('<script>alert(1)</script><br><img src=x>'),
      "&lt;script&gt;alert(1)&lt;/script&gt;<br>&lt;img src=x&gt;",
    );
    assert.equal(helpers.safeHttpUrl("javascript:alert(1)"), "");
    assert.equal(helpers.safeHttpUrl("https://example.com/\r\nURL:https://evil"), "");
    assert.equal(helpers.safeHttpUrl("  https://www.facebook.com/share/p/1GYB2woQg3/"), "https://www.facebook.com/share/p/1GYB2woQg3/");
    assert.equal(helpers.safeHttpUrl("https://gdg.community.dev/e/123/"), "https://gdg.community.dev/e/123/");
    assert.equal(helpers.safeHexColor("red; background:url(x)"), "");
    assert.equal(helpers.safeHexColor("#EA4335"), "#EA4335");

    const icsSummary = helpers.escapeIcsText("Title\r\nATTACH:https://evil.example/a");
    assert.equal(icsSummary.includes("\r"), false);
    assert.equal(icsSummary.includes("\n"), false);

    const icsDesc = helpers.escapeIcsText("Line1;a,b\\c\r\nLine2", { allowNewlines: true });
    assert.equal(icsDesc.includes("\r"), false);
    assert.equal(icsDesc.includes("\n"), false);
    assert.equal(icsDesc, "Line1\\;a\\,b\\\\c\\nLine2");

    // Exercise actual downloadICS & getGoogleCalendarURL behavior with malicious event payload
    const getGoogleSrc = extractFunction(html, "getGoogleCalendarURL");
    const downloadIcsSrc = extractFunction(html, "downloadICS");
    const capturedBlobs = [];
    const createdAnchor = { href: "", download: "", click() {} };
    const icsRunner = new Function(
      "EVENT_MODES",
      "currentMonthEvents",
      "Blob",
      "URL",
      "document",
      `
      ${escapeHtmlSrc}
      ${formatSafeDescriptionSrc}
      ${safeHttpUrlSrc}
      ${safeHexColorSrc}
      ${escapeIcsTextSrc}
      ${getGoogleSrc}
      ${downloadIcsSrc}
      return { getGoogleCalendarURL, downloadICS };
      `,
    )(
      { onsite: "現場", online: "線上", hybrid: "混合" },
      [
        {
          date: "2027-01-15",
          community: "GDG\r\nKaohsiung",
          title: "Talk\r\nATTACH:https://evil.com/pwn",
          description: "Desc<br>Line2\r\nX-EVIL:1",
          link: "javascript:alert(1)",
          mode: "hybrid",
        },
      ],
      class FakeBlob {
        constructor(parts) {
          capturedBlobs.push(parts.join(""));
        }
      },
      {
        createObjectURL: () => "blob:mock",
        revokeObjectURL: () => {},
      },
      {
        createElement: () => createdAnchor,
        body: { appendChild() {}, removeChild() {} },
      },
    );

    const gUrl = icsRunner.getGoogleCalendarURL({
      date: "2027-01-15",
      community: "GDG Kaohsiung",
      title: "Talk",
      description: "A<br>B",
      link: "javascript:alert(1)",
      mode: "online",
    });
    assert.equal(gUrl.includes("javascript:"), false);

    icsRunner.downloadICS(0);
    assert.equal(capturedBlobs.length, 1);
    const icsText = capturedBlobs[0];
    assert.equal(icsText.includes("javascript:"), false);
    assert.equal(icsText.includes("\r\nATTACH:"), false);
    assert.equal(icsText.includes("\r\nX-EVIL:"), false);
    assert.equal(icsText.includes("URL:"), false);

    // Ensure renderCalendar / renderEventList do not inject raw event fields into HTML
    const renderCalendarSrc = extractFunction(html, "renderCalendar");
    const renderEventListSrc = extractFunction(html, "renderEventList");
    for (const [fnName, src] of [
      ["renderCalendar", renderCalendarSrc],
      ["renderEventList", renderEventListSrc],
    ]) {
      assert.equal(src.includes("${event.title}"), false, `${file} ${fnName} must not interpolate unescaped event.title`);
      assert.equal(src.includes("${event.community}"), false, `${file} ${fnName} must not interpolate unescaped event.community`);
      assert.equal(src.includes("${event.description}"), false, `${file} ${fnName} must not interpolate unescaped event.description`);
      assert.equal(src.includes("${event.link}"), false, `${file} ${fnName} must not interpolate unescaped event.link`);
      assert.equal(src.includes("${event.color}"), false, `${file} ${fnName} must not interpolate unescaped event.color`);
      assert.equal(src.includes("${holidayName}"), false, `${file} ${fnName} must not interpolate unescaped holidayName`);
    }
  });
}

test("2026/calendar.html and 2027/index.html do not highlight empty future cells as bg-upcoming when closestUpcomingDate is null", async () => {
  for (const file of ["2026/calendar.html", "2027/index.html"]) {
    const html = await readFile(file, "utf8");
    const getEventDateClassSrc = extractFunction(html, "getEventDateClass");

    const runWithClosest = (closest) =>
      new Function(
        "closestUpcomingDate",
        `${getEventDateClassSrc}
         return {
           firstFuture: getEventDateClass("2099-01-01"),
           secondFuture: getEventDateClass("2099-01-02"),
           closestAfter: closestUpcomingDate,
         };`,
      )(closest);

    const noUpcoming = runWithClosest(null);
    assert.equal(noUpcoming.firstFuture, "", `${file} should not highlight 2099-01-01 when no upcoming events`);
    assert.equal(noUpcoming.secondFuture, "", `${file} should not highlight 2099-01-02 when no upcoming events`);
    assert.equal(noUpcoming.closestAfter, null, `${file} must not mutate closestUpcomingDate`);

    const withUpcoming = runWithClosest("2099-01-02");
    assert.equal(withUpcoming.firstFuture, "");
    assert.equal(withUpcoming.secondFuture, " bg-upcoming");
  }
});

test("2027/organizer.html handles hybrid events with explicit makeup mode hint", async () => {
  const org = await readFile("2027/organizer.html", "utf8");
  assert.ok(org.includes('id="mk-hybrid-hint"'));
  assert.ok(org.includes('ev?.mode !== "hybrid"'));
});

test("2026/calendar.html and 2027/index.html normalizeEvents support both 2026 flat and 2027 grouped JSON", async () => {
  const real2026 = JSON.parse(await readFile("2026/events.json", "utf8"));
  const real2027 = JSON.parse(await readFile("2027/events.json", "utf8"));

  for (const file of ["2026/calendar.html", "2027/index.html"]) {
    const html = await readFile(file, "utf8");
    const normalizeSrc = extractFunction(html, "normalizeEvents");
    const normalizeEvents = new Function(
      "EVENT_MODES",
      `${normalizeSrc}\nreturn normalizeEvents;`,
    )({ onsite: "現場", online: "線上", hybrid: "混合" });

    assert.deepEqual(normalizeEvents(null), []);
    const normalizedSample = normalizeEvents([
      null,
      { date: "2026-12-20", community: "GDG Kaohsiung", title: "Flat", color: "#EA4335" },
      {
        community: "PyLadies Kaohsiung",
        color: "#FA3C0A",
        mode: "online",
        events: [
          null,
          { date: "2027-01-10", title: "Grouped" },
          { date: "2027-02-01", title: "Proto", mode: "toString" },
        ],
      },
    ]);
    assert.equal(normalizedSample.length, 3);
    assert.equal(normalizedSample[0].mode, "onsite");
    assert.equal(normalizedSample[1].community, "PyLadies Kaohsiung");
    assert.equal(normalizedSample[1].color, "#FA3C0A");
    assert.equal(normalizedSample[1].mode, "online");
    assert.equal(normalizedSample[2].mode, "onsite");

    const from2026 = normalizeEvents(real2026);
    const from2027 = normalizeEvents(real2027);
    assert.equal(from2026.length, real2026.length);
    assert.ok(from2027.length > 0, `${file} should parse 2027 grouped events`);
    assert.ok(
      from2027.every((e) => typeof e.date === "string" && typeof e.community === "string" && typeof e.title === "string"),
      `${file} normalized 2027 events must have date, community, title`,
    );
  }
});

function createCalendarSandbox({ fetchImpl, fixedNowIso = "2026-12-05T12:00:00+08:00" }) {
  const RealDate = Date;
  const fixedMs = new RealDate(fixedNowIso).getTime();
  class MockDate extends RealDate {
    constructor(...args) {
      if (args.length === 0) {
        super(fixedMs);
      } else {
        super(...args);
      }
    }
    static now() {
      return fixedMs;
    }
  }

  function makeElement(id) {
    const listeners = new Map();
    const classes = new Set();
    return {
      id,
      innerHTML: "",
      textContent: "",
      style: {},
      dataset: {},
      classList: {
        add: (...c) => c.forEach((x) => classes.add(x)),
        remove: (...c) => c.forEach((x) => classes.delete(x)),
        toggle: (c, force) => {
          if (force === undefined) {
            if (classes.has(c)) classes.delete(c);
            else classes.add(c);
          } else if (force) {
            classes.add(c);
          } else {
            classes.delete(c);
          }
        },
        contains: (c) => classes.has(c),
      },
      addEventListener: (type, fn) => {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      click: () => {
        for (const fn of listeners.get("click") || []) fn();
      },
      querySelectorAll: () => [],
    };
  }

  const elements = new Map(
    [
      "calendar-title-date",
      "prev-month",
      "next-month",
      "view-calendar-btn",
      "view-list-btn",
      "calendar-root",
      "event-list-card",
      "event-list-root",
      "event-count-text",
      "mode-filter-bar",
    ].map((id) => [id, makeElement(id)]),
  );

  const docListeners = new Map();
  const windowObj = { innerWidth: 1200 };
  const documentObj = {
    getElementById: (id) => elements.get(id) || null,
    addEventListener: (type, fn) => {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
  };

  const sandbox = {
    window: windowObj,
    document: documentObj,
    globalThis: {},
    Date: MockDate,
    URL,
    Map,
    Set,
    Promise,
    Array,
    Object,
    String,
    Number,
    RegExp,
    Math,
    console,
    fetch: fetchImpl,
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  return {
    sandbox,
    elements,
    triggerDomReady: () => {
      for (const fn of docListeners.get("DOMContentLoaded") || []) fn();
    },
  };
}

function extractInlineCalendarScript(html) {
  const m = html.match(/<script>\s*(document\.addEventListener\("DOMContentLoaded"[\s\S]*?)<\/script>/);
  assert.ok(m, "missing DOMContentLoaded inline calendar script");
  return m[1];
}

test("2026/calendar.html loads 2027 events and holidays symmetrically, and 2027/index.html loads 2026 events and holidays", async () => {
  const files = {
    "2026/events.json": await readFile("2026/events.json", "utf8"),
    "2026/holidays.json": await readFile("2026/holidays.json", "utf8"),
    "2027/events.json": await readFile("2027/events.json", "utf8"),
    "2027/holidays.json": await readFile("2027/holidays.json", "utf8"),
  };

  const makeFetchFor = (baseYear, { failCrossYear = false } = {}) => {
    const requested = [];
    const fetchImpl = async (url) => {
      requested.push(url);
      let key;
      if (url === "events.json") key = `${baseYear}/events.json`;
      else if (url === "holidays.json") key = `${baseYear}/holidays.json`;
      else if (url === "../2027/events.json") key = "2027/events.json";
      else if (url === "../2027/holidays.json") key = "2027/holidays.json";
      else if (url === "../2026/events.json") key = "2026/events.json";
      else if (url === "../2026/holidays.json") key = "2026/holidays.json";

      if (failCrossYear && url.startsWith("../")) {
        return { ok: false, status: 404, json: async () => ({}) };
      }
      if (!key || !files[key]) {
        return { ok: false, status: 404, json: async () => ({}) };
      }
      const body = files[key];
      return { ok: true, status: 200, json: async () => JSON.parse(body) };
    };
    return { fetchImpl, requested };
  };

  // 1. 2026/calendar.html reads 2026 + 2027 events & holidays
  {
    const html2026 = await readFile("2026/calendar.html", "utf8");
    const { fetchImpl, requested } = makeFetchFor("2026");
    const { sandbox, elements, triggerDomReady } = createCalendarSandbox({ fetchImpl });
    vm.runInContext(extractInlineCalendarScript(html2026), sandbox);
    triggerDomReady();
    await new Promise((r) => setTimeout(r, 20));

    assert.deepEqual(
      requested.sort(),
      ["../2027/events.json", "../2027/holidays.json", "events.json", "holidays.json"].sort(),
    );
    assert.equal(elements.get("calendar-title-date").textContent, "2026 年 12 月");
    assert.ok(elements.get("calendar-root").innerHTML.includes("行憲"));

    // Navigate forward to 2027-01
    elements.get("next-month").click();
    assert.equal(elements.get("calendar-title-date").textContent, "2027 年 1 月");
    assert.ok(elements.get("calendar-root").innerHTML.includes("元旦"));
    assert.ok(elements.get("calendar-root").innerHTML.includes("g0v 台灣零時政府"));
    assert.ok(elements.get("calendar-root").innerHTML.includes("第柒拾陸次高屏共振黑客松 g0v"));
    assert.ok(elements.get("event-list-root").innerHTML.includes("第柒拾陸次高屏共振黑客松 g0v"));
  }

  // 2. 2027/index.html reads 2026 + 2027 events & holidays
  {
    const html2027 = await readFile("2027/index.html", "utf8");
    const { fetchImpl, requested } = makeFetchFor("2027");
    const { sandbox, elements, triggerDomReady } = createCalendarSandbox({ fetchImpl });
    vm.runInContext(extractInlineCalendarScript(html2027), sandbox);
    triggerDomReady();
    await new Promise((r) => setTimeout(r, 20));

    assert.deepEqual(
      requested.sort(),
      ["../2026/events.json", "../2026/holidays.json", "events.json", "holidays.json"].sort(),
    );
    assert.equal(elements.get("calendar-title-date").textContent, "2027 年 1 月");
    assert.ok(elements.get("calendar-root").innerHTML.includes("元旦"));
    assert.ok(elements.get("calendar-root").innerHTML.includes("g0v 台灣零時政府"));

    // Navigate back to 2026-12
    elements.get("prev-month").click();
    assert.equal(elements.get("calendar-title-date").textContent, "2026 年 12 月");
    assert.ok(elements.get("calendar-root").innerHTML.includes("行憲"));
    assert.ok(elements.get("calendar-root").innerHTML.includes("SantaCode 2026"));
  }

  // 3. Cross-year 404 fallback should not break primary year rendering
  for (const [file, baseYear, expectedTitle, expectedText] of [
    ["2026/calendar.html", "2026", "2026 年 12 月", "SantaCode 2026"],
    ["2027/index.html", "2027", "2027 年 1 月", "g0v 台灣零時政府"],
  ]) {
    const html = await readFile(file, "utf8");
    const { fetchImpl } = makeFetchFor(baseYear, { failCrossYear: true });
    const { sandbox, elements, triggerDomReady } = createCalendarSandbox({ fetchImpl });
    vm.runInContext(extractInlineCalendarScript(html), sandbox);
    triggerDomReady();
    await new Promise((r) => setTimeout(r, 20));

    assert.equal(elements.get("calendar-title-date").textContent, expectedTitle);
    assert.ok(elements.get("calendar-root").innerHTML.includes(expectedText));
  }
});
