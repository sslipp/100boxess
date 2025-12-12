const NOTION_VERSION = "2022-06-28";

function json(statusCode, body) {
  return {
    statusCode,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Headers": "Content-Type",
      "Access-Control-Allow-Methods": "GET,PATCH,OPTIONS",
    },
    body: JSON.stringify(body),
  };
}

async function notionFetch(path, method, payload) {
  const token = process.env.NOTION_TOKEN;
  if (!token) throw new Error("Missing NOTION_TOKEN env var");

  const res = await fetch(`https://api.notion.com/v1${path}`, {
    method,
    headers: {
      "Authorization": `Bearer ${token}`,
      "Notion-Version": NOTION_VERSION,
      "Content-Type": "application/json",
    },
    body: payload ? JSON.stringify(payload) : undefined,
  });

  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text }; }

  if (!res.ok) {
    const msg = data?.message || `Notion API error (${res.status})`;
    const err = new Error(msg);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

function pageToBox(page) {
  const p = page.properties || {};
  const idx = p.Idx?.number ?? null;

  const titleArr = p.Name?.title || [];
  const title = titleArr[0]?.plain_text || (idx ? `Сделка ${idx}` : "Сделка");

  const date = p.Date?.date?.start || "";
  const tradeIdArr = p.TradeID?.rich_text || [];
  const tradeId = tradeIdArr[0]?.plain_text || "";

  const done = !!p.Done?.checkbox;

  return {
    pageId: page.id,
    idx,
    title,
    date,
    tradeId,
    done,
  };
}

async function getAllBoxes(databaseId) {
  let cursor = undefined;
  const all = [];

  while (true) {
    const payload = {
      page_size: 100,
      sorts: [{ property: "Idx", direction: "ascending" }],
    };
    if (cursor) payload.start_cursor = cursor;

    const data = await notionFetch(`/databases/${databaseId}/query`, "POST", payload);

    for (const page of data.results || []) {
      all.push(pageToBox(page));
    }

    if (!data.has_more) break;
    cursor = data.next_cursor;
    if (!cursor) break;
  }

  // Фильтруем только те, у кого есть idx
  return all.filter(b => Number.isFinite(b.idx)).sort((a,b) => a.idx - b.idx);
}

async function updateBox(pageId, patch) {
  // patch: {done?, title?, date?, tradeId?}
  const properties = {};

  if (typeof patch.done === "boolean") {
    properties.Done = { checkbox: patch.done };
  }

  if (typeof patch.title === "string") {
    const t = patch.title.trim() || "Сделка";
    properties.Name = { title: [{ text: { content: t } }] };
  }

  if (patch.date !== undefined) {
    // date: "" -> очистить
    properties.Date = patch.date
      ? { date: { start: patch.date } }
      : { date: null };
  }

  if (patch.tradeId !== undefined) {
    const v = (patch.tradeId || "").trim();
    properties.TradeID = v
      ? { rich_text: [{ text: { content: v } }] }
      : { rich_text: [] };
  }

  const data = await notionFetch(`/pages/${pageId}`, "PATCH", { properties });
  return pageToBox(data);
}

exports.handler = async (event) => {
  try {
    if (event.httpMethod === "OPTIONS") return json(200, { ok: true });

    const databaseId = process.env.NOTION_DATABASE_ID;
    if (!databaseId) return json(500, { ok: false, error: "Missing NOTION_DATABASE_ID env var" });

    if (event.httpMethod === "GET") {
      const boxes = await getAllBoxes(databaseId);
      return json(200, { ok: true, boxes });
    }

    if (event.httpMethod === "PATCH") {
      const body = event.body ? JSON.parse(event.body) : {};
      const pageId = body.pageId;
      if (!pageId) return json(400, { ok: false, error: "pageId is required" });

      const updated = await updateBox(pageId, {
        done: body.done,
        title: body.title,
        date: body.date,
        tradeId: body.tradeId,
      });
      return json(200, { ok: true, box: updated });
    }

    return json(405, { ok: false, error: "Method not allowed" });
  } catch (e) {
    const status = e.status || 500;
    return json(status, { ok: false, error: e.message, details: e.data || null });
  }
};
