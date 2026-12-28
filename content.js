(() => {
  const KEY = "privateServerLinks"; // same data/export format as RoSeal
  const MAX_NAME = 25;
  const statusCache = new Map();
  const names = new Map();
  let game, panel, list, message, offeredCurrent = false;

  const el = (tag, props = {}, ...kids) => {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...kids);
    return node;
  };
  const button = (text, onclick, cls = "") =>
    el("button", { type: "button", textContent: text, onclick, className: "psl-btn " + cls });
  const say = (text) => (message.textContent = text);

  const load = async () => (await chrome.storage.local.get(KEY))[KEY]?.[game.universeId]?.data ?? [];
  async function save(change) {
    const all = (await chrome.storage.local.get(KEY))[KEY] ?? {};
    all[game.universeId] = { data: change(all[game.universeId]?.data ?? []) };
    await chrome.storage.local.set({ [KEY]: all });
    await render();
  }

  // Old links carry ?privateServerLinkCode=, newer ones are /share?code=&type=Server
  function parse(text) {
    const v1 = text.match(/\d{32}/)?.[0] ?? text.match(/\?privateserverlinkcode=([a-z0-9-]{32})/i)?.[1];
    if (v1) return { linkCode: v1, linkCodeVariant: 1 };
    const v2 = text.match(/[a-f0-9]{32}/)?.[0];
    return v2 ? { linkCode: v2, linkCodeVariant: 2 } : null;
  }
  const linkFor = (s) =>
    s.linkCodeVariant === 2
      ? `https://www.roblox.com/share?code=${s.linkCode}&type=Server`
      : `https://www.roblox.com/games/${game.placeId}/game?privateServerLinkCode=${s.linkCode}`;

  async function resolveShare(linkId, token = "") {
    const res = await fetch("https://apis.roblox.com/sharelinks/v1/resolve-link", {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json", "X-CSRF-TOKEN": token },
      body: JSON.stringify({ linkType: "Server", linkId }),
    });
    const fresh = res.headers.get("x-csrf-token");
    if (res.status === 403 && fresh && !token) return resolveShare(linkId, fresh);
    if (!res.ok) throw new Error(res.status);
    return (await res.json()).privateServerInviteData;
  }

  async function check(server) {
    let code = server.linkCode, ownerId = server.ownerId;
    if (server.linkCodeVariant === 2) {
      const invite = await resolveShare(code);
      if (invite?.universeId !== game.universeId) return { valid: false };
      code = invite.linkCode;
      ownerId = invite.ownerUserId;
    }
    const res = await fetch(`/games/${game.placeId}/game?privateServerLinkCode=${encodeURIComponent(code)}`, { credentials: "include" });
    if (!res.ok) throw new Error(res.status);
    const accessCode = (await res.text()).match(/joinPrivateGame\(\d+?, '(.+?)', '.+?'\)/)?.[1];
    return { valid: !!accessCode, accessCode, linkCode: code, ownerId };
  }

  async function ownerName(id) {
    if (!names.has(id)) {
      const res = await fetch(`https://users.roblox.com/v1/users/${id}`);
      if (!res.ok) return "";
      names.set(id, (await res.json()).name);
    }
    return names.get(id);
  }

  function card(server) {
    const owner = el("div", { className: "psl-muted" });
    const state = el("div", { className: "psl-muted", textContent: "Checking…" });
    const join = button("Join", null, "psl-primary");
    join.disabled = true;

    const key = game.universeId + ":" + server.linkCode;
    if (!statusCache.has(key)) statusCache.set(key, check(server));
    statusCache.get(key).then(async (s) => {
      state.textContent = s.valid ? "" : "Invalid or expired link";
      join.disabled = !s.valid;
      join.onclick = () => document.dispatchEvent(new CustomEvent("psl-join", {
        detail: JSON.stringify({ placeId: game.placeId, accessCode: s.accessCode, linkCode: s.linkCode }),
      }));
      const id = s.ownerId ?? server.ownerId;
      if (id) owner.textContent = "Owner: " + ((await ownerName(id)) || id);
    }).catch(() => {
      statusCache.delete(key);
      state.textContent = "Couldn't check this link";
    });

    const edit = async () => {
      const name = prompt("Server name", server.name);
      if (name === null) return;
      const link = prompt("Server link", linkFor(server));
      if (link === null) return;
      const found = parse(link);
      if (!found) return say("That doesn't look like a private server link.");
      const changed = found.linkCode !== server.linkCode;
      if (changed && (await load()).some((s) => s.linkCode === found.linkCode)) return say("That link is already saved.");
      save((data) => data.map((s) => s.linkCode !== server.linkCode ? s : {
        ...s, ...(changed ? { ...found, ownerId: undefined } : {}),
        name: name.slice(0, MAX_NAME), updated: Date.now() / 1000,
      }));
    };

    return el("li", { className: "psl-card" },
      el("strong", { textContent: server.name || "Unnamed server" }),
      owner,
      el("div", { className: "psl-muted", textContent: "Updated " + new Date(server.updated * 1000).toLocaleDateString() }),
      state,
      join,
      el("div", { className: "psl-row" },
        button("Copy", () => navigator.clipboard.writeText(linkFor(server))),
        button("Edit", edit),
        button("Remove", () => confirm("Remove this server link?") && save((d) => d.filter((s) => s.linkCode !== server.linkCode)))));
  }

  async function add(link) {
    const found = parse(link);
    if (!found) return say("That doesn't look like a private server link.");
    if ((await load()).some((s) => s.linkCode === found.linkCode)) return say("That link is already saved.");
    const name = prompt("Server name", "");
    if (name === null) return;
    say("");
    await save((data) => [...data, { ...found, name: name.slice(0, MAX_NAME), updated: Date.now() / 1000 }]);
  }

  async function exportLinks() {
    const data = await load();
    if (!data.length) return say("Nothing to export yet.");
    const url = URL.createObjectURL(new Blob([JSON.stringify({ data, version: 1 })], { type: "application/json" }));
    el("a", { href: url, download: `private-servers-${game.placeId}.json` }).click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function importLinks(file) {
    try {
      const json = JSON.parse(await file.text());
      if (json.version !== 1 || !Array.isArray(json.data)) throw 0;
      const seen = new Set((await load()).map((s) => s.linkCode));
      const fresh = json.data.filter((s) => {
        const ok = typeof s?.name === "string" && s.name.length <= MAX_NAME && typeof s.updated === "number" &&
          /^[a-z0-9-]{32}$/i.test(s.linkCode) && !seen.has(s.linkCode);
        if (ok) seen.add(s.linkCode);
        return ok;
      });
      await save((data) => [...data, ...fresh]);
      say(`Imported ${fresh.length}, skipped ${json.data.length - fresh.length}.`);
    } catch {
      say("That file isn't a valid server export.");
    }
  }

  async function render() {
    const data = await load();
    list.replaceChildren(...(data.length ? data.map(card) : [el("li", { textContent: "No saved server links." })]));
  }

  function mount() {
    const meta = document.querySelector("#game-detail-meta-data");
    const host = document.querySelector("#running-game-instances-container") ?? document.querySelector("#game-instances");
    if (!meta || !host || panel?.isConnected) return;
    game = { placeId: Number(meta.dataset.placeId), universeId: Number(meta.dataset.universeId) };

    const input = el("input", { type: "text", placeholder: "Paste a private server link", className: "psl-input" });
    const file = el("input", { type: "file", accept: ".json", hidden: true });
    file.onchange = () => { if (file.files[0]) importLinks(file.files[0]); file.value = ""; };
    message = el("div", { className: "psl-muted" });
    list = el("ul", { className: "psl-list" });
    panel = el("div", { id: "psl-panel" },
      el("h2", { textContent: "Saved Server Links" }),
      el("div", { className: "psl-row" }, input,
        button("Add", () => add(input.value.trim()), "psl-primary"),
        button("Import", () => file.click()),
        button("Export", exportLinks), file),
      message, list);
    host.prepend(panel);
    render();

    const current = new URLSearchParams(location.search).get("privateServerLinkCode");
    if (current && !offeredCurrent) {
      offeredCurrent = true;
      input.value = location.href;
      say("Press Add to save the link you opened.");
    }
  }

  new MutationObserver(mount).observe(document.body, { childList: true, subtree: true });
  mount();
})();
