export default {
  async fetch(req, env) {
    const u = new URL(req.url);
    const tgUrl = "https://" + "api.telegram.org/bot" + env.BOT_TOKEN + "/";
    const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET,POST,OPTIONS", "Access-Control-Allow-Headers": "Content-Type" };
    if (req.method === "OPTIONS") return new Response(null, { headers: cors });

    const callTg = (m, b) => fetch(tgUrl + m, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(b) });

    if (u.pathname === "/setup") {
      const r = await callTg("setWebhook", { url: u.origin + "/webhook" });
      return new Response(await r.text(), { headers: { "Content-Type": "application/json" } });
    }

    if (u.pathname === "/api/send-code" && req.method === "POST") {
      const { phone } = await req.json();
      const p = phone.replace(/[^+\d]/g, "");
      const user = await env.DB.prepare("SELECT * FROM users WHERE phone=?").bind(p).first();
      if (!user) return Response.json({ ok: false, error: "Сначала получи номер в боте!" }, { headers: cors });
      const code = String(Math.floor(10000 + Math.random() * 90000));
      await env.DB.prepare("INSERT OR REPLACE INTO auth_codes VALUES (?,?,?)").bind(p, code, Date.now() + 300000).run();
      await callTg("sendMessage", { chat_id: user.tg_id, text: "Код входа в Creppygram: " + code });
      return Response.json({ ok: true }, { headers: cors });
    }

    if (u.pathname === "/api/verify-code" && req.method === "POST") {
      const { phone, code } = await req.json();
      const p = phone.replace(/[^+\d]/g, "");
      const row = await env.DB.prepare("SELECT * FROM auth_codes WHERE phone=? AND code=?").bind(p, code).first();
      if (!row || row.expires_at < Date.now()) return Response.json({ ok: false, error: "Неверный код" }, { headers: cors });
      await env.DB.prepare("DELETE FROM auth_codes WHERE phone=?").bind(p).run();
      const user = await env.DB.prepare("SELECT * FROM users WHERE phone=?").bind(p).first();
      const gifts = await env.DB.prepare("SELECT * FROM gifts WHERE owner_tg_id=? ORDER BY id DESC").bind(user.tg_id).all();
      return Response.json({ ok: true, tgId: user.tg_id, user, gifts: gifts.results || [] }, { headers: cors });
    }

    if (u.pathname === "/api/state" && req.method === "POST") {
      const { tg_id } = await req.json();
      const user = await env.DB.prepare("SELECT * FROM users WHERE tg_id=?").bind(tg_id).first();
      const gifts = await env.DB.prepare("SELECT * FROM gifts WHERE owner_tg_id=? ORDER BY id DESC").bind(tg_id).all();
      const users = await env.DB.prepare("SELECT tg_id, first_name, phone, username, is_admin FROM users WHERE phone IS NOT NULL").all();
      const msgs = await env.DB.prepare("SELECT * FROM messages WHERE from_tg_id=? OR to_tg_id=? ORDER BY id ASC LIMIT 200").bind(tg_id, tg_id).all();
      return Response.json({ ok: true, user, gifts: gifts.results || [], users: users.results || [], messages: msgs.results || [] }, { headers: cors });
    }

    if (u.pathname === "/api/send-msg" && req.method === "POST") {
      const { from_tg_id, to_tg_id, text } = await req.json();
      if (!text?.trim()) return Response.json({ ok: false }, { headers: cors });
      await env.DB.prepare("INSERT INTO messages (from_tg_id, to_tg_id, text, created_at) VALUES (?,?,?,?)").bind(from_tg_id, to_tg_id, text.trim(), Date.now()).run();
      return Response.json({ ok: true }, { headers: cors });
    }

    if (u.pathname === "/api/buy-gift" && req.method === "POST") {
      const { tg_id, gift_name, price } = await req.json();
      const user = await env.DB.prepare("SELECT * FROM users WHERE tg_id=?").bind(tg_id).first();
      if (!user || user.stars < price) return Response.json({ ok: false, error: "Не хватает звёзд!" }, { headers: cors });
      await env.DB.prepare("UPDATE users SET stars=stars-? WHERE tg_id=?").bind(price, tg_id).run();
      await env.DB.prepare("INSERT INTO gifts (owner_tg_id, gift_name, model, backdrop, is_upgraded) VALUES (?,?,?,?,0)").bind(tg_id, gift_name, "Обычный", "Классика").run();
      return Response.json({ ok: true }, { headers: cors });
    }

    if (u.pathname === "/api/upgrade-gift" && req.method === "POST") {
      const { tg_id, gift_id, model, backdrop } = await req.json();
      const user = await env.DB.prepare("SELECT * FROM users WHERE tg_id=?").bind(tg_id).first();
      if (!user || user.stars < 100) return Response.json({ ok: false, error: "Нужно 100 ⭐ для улучшения!" }, { headers: cors });
      await env.DB.prepare("UPDATE users SET stars=stars-100 WHERE tg_id=?").bind(tg_id).run();
      await env.DB.prepare("UPDATE gifts SET is_upgraded=1, model=?, backdrop=? WHERE id=? AND owner_tg_id=?").bind(model, backdrop, gift_id, tg_id).run();
      return Response.json({ ok: true }, { headers: cors });
    }

    if (u.pathname === "/webhook" && req.method === "POST") {
      const upd = await req.json();
      if (upd.message) {
        const m = upd.message, id = String(m.chat.id), t = (m.text || "").trim();
        const adm = id === String(env.ADMIN_ID || "");
        await env.DB.prepare("INSERT OR IGNORE INTO users (tg_id,first_name,is_admin) VALUES (?,?,?)").bind(id, m.from.first_name || "User", adm ? 1 : 0).run();

        if (adm && t.startsWith("/")) {
          const [cmd, val, target] = t.split(" ");
          const to = target || id;
          if (cmd === "/stars" && val) { await env.DB.prepare("UPDATE users SET stars=stars+? WHERE tg_id=?").bind(+val, to).run(); await callTg("sendMessage", { chat_id: id, text: "+" + val + " звезд" }); return new Response("ok"); }
          if (cmd === "/grams" && val) { await env.DB.prepare("UPDATE users SET grams=grams+? WHERE tg_id=?").bind(+val, to).run(); await callTg("sendMessage", { chat_id: id, text: "+" + val + " GRAM" }); return new Response("ok"); }
          if (cmd === "/num" && val) { await env.DB.prepare("UPDATE users SET phone=? WHERE tg_id=?").bind(val, to).run(); await callTg("sendMessage", { chat_id: id, text: "Номер: " + val }); return new Response("ok"); }
          if (cmd === "/nft" && val) { await env.DB.prepare("UPDATE users SET username=? WHERE tg_id=?").bind(val.replace("@", ""), to).run(); await callTg("sendMessage", { chat_id: id, text: "NFT-юз: @" + val.replace("@", "") }); return new Response("ok"); }
        }

        const user = await env.DB.prepare("SELECT * FROM users WHERE tg_id=?").bind(id).first();
        const kb = [[{ text: "Фри номер" }, { text: "Профиль" }], [{ text: "Донат (+888 / NFT / Звезды)" }]];
        if (adm) kb.push([{ text: "Админка" }]);

        if (t === "/start") await callTg("sendMessage", { chat_id: id, text: "Добро пожаловать в Creppygram!", reply_markup: { keyboard: kb, resize_keyboard: true } });
        else if (t === "Фри номер") {
          if (user.phone) await callTg("sendMessage", { chat_id: id, text: "Твой номер: " + user.phone });
          else await callTg("sendMessage", { chat_id: id, text: "Выбери страну:", reply_markup: { inline_keyboard: [[{ text: "+380", callback_data: "g380" }, { text: "+7", callback_data: "g7" }]] } });
        } else if (t === "Профиль") {
          await callTg("sendMessage", { chat_id: id, text: "Номер: " + (user.phone || "Нет") + "\nNFT-юз: " + (user.username ? "@" + user.username : "Нет") + "\nЗвезды: " + user.stars + "\nGRAM: " + user.grams });
        } else if (t === "Донат (+888 / NFT / Звезды)") {
          await callTg("sendMessage", { chat_id: id, text: "Прайс Creppygram (грн):\n+888 — 150 грн\nNFT-юз — от 100 грн\n1000 Звезд — 50 грн\n100 GRAM — 80 грн\n\nПиши админу!" });
        } else if (t === "Админка" && adm) {
          await callTg("sendMessage", { chat_id: id, text: "Команды:\n/num +88800000000\n/nft durov\n/stars 1000000\n/grams 50000" });
        }
      }

      if (upd.callback_query) {
        const cb = upd.callback_query, id = String(cb.from.id);
        const user = await env.DB.prepare("SELECT * FROM users WHERE tg_id=?").bind(id).first();
        if (!user.phone) {
          const ph = cb.data === "g380" ? "+380" + Math.floor(1e8 + Math.random() * 9e8) : "+7" + Math.floor(1e9 + Math.random() * 9e9);
          await env.DB.prepare("UPDATE users SET phone=? WHERE tg_id=?").bind(ph, id).run();
          await callTg("sendMessage", { chat_id: id, text: "Твой номер: " + ph });
        }
        await callTg("answerCallbackQuery", { callback_query_id: cb.id });
      }
      return new Response("ok");
    }
    return new Response("Creppygram API");
  }
};
