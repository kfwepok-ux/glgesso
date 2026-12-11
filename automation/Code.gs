// GL Gesso: recebe os leads do quiz do site, grava na aba "Leads do site" da planilha
// "Gestão de Tráfego | GL Gesso" e avisa a equipe por e-mail.

// Modo teste: e-mail só para TEST_EMAIL e Observação "Teste" na planilha. Em produção, mantenha false.
const TEST_MODE = false;
const TEST_EMAIL = "kaioapchagas@gmail.com";

const SCRIPT_VERSION = "gl-gesso-quiz-v3";

const CONFIG = {
  SPREADSHEET_ID: "1Wbp_T96Wy814Tukge5X-TSIsirwCLkfI2Xrhas3leUo",
  SHEET_NAME: "Leads do site",
  EMAIL_RECIPIENTS: ["kaioapchagas@gmail.com", "ysousalima00@gmail.com"],
  BRAND_NAME: "GL Gesso",
  // Lembrete semanal (sábado 10h). Testado em 11/12/2026; Yuri incluído depois do teste.
  LEMBRETE_RECIPIENTS: ["kfwepok@gmail.com", "ysousalima00@gmail.com"],
  // URL /exec da implantação "Quiz do site v1" (a mesma de assets/js/quiz.js).
  WEBAPP_URL: "https://script.google.com/macros/s/AKfycbztOiPXCjN_OYjf2RIfzlwgYwjJmex4FqaD__qZnhTnr4Tud0qFgJRbzERgxMEH4qMn/exec",
};

// Opções da lista suspensa "Status" da aba.
const STATUS_OPTIONS = ["Fechado", "Orçamento Enviado", "Não Fechou", "Lead Desqualificado"];

// Ordem oficial da aba "Leads do site", definida pela equipe em 11/11/2026.
// "Status" é a lista suspensa da equipe (Fechado / Orçamento Enviado / Lead Desqualificado):
// o lead chega com ela em branco e o script nunca a preenche.
const HEADERS = [
  "Lead", "1º contato", "Nome", "Status", "Valor do Orçamento", "Serviço", "Observação",
  "Telefone", "Cidade", "E-mail", "Bairro", "Tamanho (m²)", "Prazo", "Origem", "ID",
];

// Execute uma vez no editor (Executar → autorizar) para conceder acesso à planilha e ao envio
// de e-mails. Não grava nada nem envia mensagens.
function autorizar() {
  const sheetName = SpreadsheetApp.openById(CONFIG.SPREADSHEET_ID).getName();
  console.log("Planilha: " + sheetName + " · cota de e-mails restante hoje: " + MailApp.getRemainingDailyQuota());
}

function doGet(e) {
  if (e && e.parameter && e.parameter.p === "leads") return paginaLeads_(e.parameter.k);
  return jsonResponse_({ ok: true, version: SCRIPT_VERSION, sheet: CONFIG.SHEET_NAME, message: "Endpoint ativo. Envie leads via POST." });
}

function doPost(e) {
  const lock = LockService.getScriptLock();
  let locked = false;
  try {
    lock.waitLock(30000);
    locked = true;
    const lead = normalizeLead_(parseRequest_(e));
    preventAccidentalDuplicate_(lead);
    const sheet = getLeadSheet_();
    const map = ensureHeaders_(sheet);
    const row = writeLead_(sheet, map, lead);
    // O lead já está salvo; uma falha no e-mail não desfaz a gravação.
    let notification = "sent";
    try {
      sendLeadEmail_(lead, sheet, row);
    } catch (mailError) {
      console.error("E-mail não enviado para a linha " + row + ": " + mailError);
      notification = "failed";
    }
    return jsonResponse_({ ok: true, id: lead.id, row: row, notification: notification });
  } catch (err) {
    console.error(err);
    return jsonResponse_({ ok: false, error: String(err && err.message ? err.message : err) });
  } finally {
    if (locked) lock.releaseLock();
  }
}

function parseRequest_(e) {
  if (!e || !e.postData || !e.postData.contents) throw new Error("POST sem corpo.");
  try {
    return JSON.parse(e.postData.contents);
  } catch (err) {
    throw new Error("JSON inválido.");
  }
}

function normalizeLead_(raw) {
  const lead = {
    id: sanitize_(raw.id) || Utilities.getUuid(),
    created_at: new Date(),
    nome: sanitize_(raw.nome),
    whatsapp: sanitizePhone_(raw.whatsapp),
    email: sanitize_(raw.email).toLowerCase(),
    servico: sanitize_(raw.servico),
    regiao: sanitize_(raw.regiao),
    bairro: sanitize_(raw.bairro),
    medida: sanitize_(raw.medida),
    prazo: sanitize_(raw.prazo),
    origem_cta: sanitize_(raw.origem_cta),
    pagina_origem: sanitize_(raw.pagina_origem),
  };
  if (lead.nome.length < 2) throw new Error("Nome inválido.");
  if (lead.whatsapp.replace(/\D/g, "").length < 10) throw new Error("WhatsApp inválido.");
  if (lead.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(lead.email)) throw new Error("E-mail inválido.");
  ["servico", "regiao", "medida", "prazo"].forEach(function (field) {
    if (!lead[field]) throw new Error("Campo obrigatório ausente: " + field + ".");
  });
  return lead;
}

function preventAccidentalDuplicate_(lead) {
  const cache = CacheService.getScriptCache();
  const key = ["lead", lead.whatsapp.replace(/\D/g, ""), lead.servico].join(":");
  if (cache.get(key)) throw new Error("Lead duplicado detectado há poucos segundos.");
  cache.put(key, "1", 30);
}

function getLeadSheet_() {
  const spreadsheet = SpreadsheetApp.openById(CONFIG.SPREADSHEET_ID);
  return spreadsheet.getSheetByName(CONFIG.SHEET_NAME) || spreadsheet.insertSheet(CONFIG.SHEET_NAME);
}

// Localiza as colunas pelo nome. Cabeçalhos que faltarem entram nas colunas vazias
// à direita; os existentes nunca são reescritos, então a equipe pode reordenar a aba.
// Com nome repetido, o mapa aponta para a 1ª ocorrência.
function ensureHeaders_(sheet) {
  const lastColumn = sheet.getLastColumn();
  if (lastColumn === 0) {
    sheet.getRange(1, 1, 1, HEADERS.length).setValues([HEADERS]).setFontWeight("bold");
    sheet.setFrozenRows(1);
  } else {
    const current = sheet.getRange(1, 1, 1, lastColumn).getValues()[0].map(function (h) { return String(h).trim(); });
    const needed = {};
    let next = lastColumn + 1;
    HEADERS.forEach(function (header) {
      needed[header] = (needed[header] || 0) + 1;
      const existing = current.filter(function (h) { return h === header; }).length;
      if (existing < needed[header]) {
        sheet.getRange(1, next).setValue(header).setFontWeight("bold");
        next++;
      }
    });
  }
  const headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0].map(function (h) { return String(h).trim(); });
  const map = {};
  HEADERS.forEach(function (header) { map[header] = headers.indexOf(header) + 1; });
  return map;
}

// Escreve só as colunas do quiz; Status, Valor do Orçamento e Observação ficam com a equipe.
function writeLead_(sheet, map, lead) {
  const row = sheet.getLastRow() + 1;
  const values = {
    "Lead": 1,
    "1º contato": lead.created_at,
    "Serviço": sheetValue_(lead.servico),
    "Nome": sheetValue_(lead.nome),
    "Telefone": sheetValue_(lead.whatsapp),
    "Cidade": sheetValue_(lead.regiao),
    "E-mail": sheetValue_(lead.email),
    "Bairro": sheetValue_(lead.bairro),
    "Tamanho (m²)": sheetValue_(lead.medida),
    "Prazo": sheetValue_(lead.prazo),
    "Origem": sheetValue_([lead.origem_cta, lead.pagina_origem].filter(String).join(" · ")),
    "ID": sheetValue_(lead.id),
  };
  if (TEST_MODE) values["Observação"] = "Teste";
  Object.keys(values).forEach(function (header) {
    sheet.getRange(row, map[header]).setValue(values[header]);
  });
  sheet.getRange(row, map["1º contato"]).setNumberFormat("dd/MM/yyyy HH:mm");
  SpreadsheetApp.flush();
  return row;
}

function sendLeadEmail_(lead, sheet, row) {
  const baseSubject = "🟢 Novo lead " + CONFIG.BRAND_NAME + " — " + lead.servico + " — " + lead.nome;
  const rowUrl = "https://docs.google.com/spreadsheets/d/" + CONFIG.SPREADSHEET_ID + "/edit#gid=" + sheet.getSheetId() + "&range=A" + row;
  const digits = lead.whatsapp.replace(/\D/g, "");
  const waUrl = "https://wa.me/" + (digits.length <= 11 ? "55" + digits : digits);
  const message = {
    to: TEST_MODE ? TEST_EMAIL : CONFIG.EMAIL_RECIPIENTS.join(","),
    subject: TEST_MODE ? "[TESTE] " + baseSubject : baseSubject,
    body: buildEmailPlain_(lead, rowUrl, waUrl),
    htmlBody: buildEmailHtml_(lead, rowUrl, waUrl),
    name: CONFIG.BRAND_NAME + " Leads",
  };
  if (lead.email) message.replyTo = lead.email;
  MailApp.sendEmail(message);
}

function emailRows_(lead) {
  return [
    ["Nome", lead.nome],
    ["WhatsApp", lead.whatsapp],
    ["E-mail", lead.email],
    ["Serviço", lead.servico],
    ["Região", lead.regiao],
    ["Bairro", lead.bairro],
    ["Tamanho", lead.medida],
    ["Prazo", lead.prazo],
    ["Botão de origem", lead.origem_cta],
    ["Página", lead.pagina_origem],
    ["Recebido em", Utilities.formatDate(lead.created_at, "America/Sao_Paulo", "dd/MM/yyyy HH:mm")],
  ];
}

function buildEmailHtml_(lead, rowUrl, waUrl) {
  const rows = emailRows_(lead).map(function (r) {
    return '<tr><td style="font-weight:bold;border-bottom:1px solid #eee;padding:6px 12px 6px 0">' + escapeHtml_(r[0]) +
      '</td><td style="border-bottom:1px solid #eee;padding:6px 0">' + escapeHtml_(r[1] || "—") + "</td></tr>";
  }).join("");
  return '<div style="font-family:Arial,sans-serif;color:#111;line-height:1.5">' +
    "<h2>Novo pedido de orçamento pelo site</h2>" +
    '<table cellspacing="0" style="border-collapse:collapse">' + rows + "</table>" +
    '<p style="margin:24px 0 12px"><a href="' + waUrl + '" style="background:#25D366;color:#0a0e14;font-weight:bold;padding:12px 20px;border-radius:8px;text-decoration:none">Chamar no WhatsApp</a></p>' +
    '<p><a href="' + rowUrl + '">Abrir a linha na planilha</a></p>' +
    "</div>";
}

function buildEmailPlain_(lead, rowUrl, waUrl) {
  const lines = ["Novo pedido de orçamento pelo site", ""];
  emailRows_(lead).forEach(function (r) { lines.push(r[0] + ": " + (r[1] || "—")); });
  lines.push("", "Chamar no WhatsApp: " + waUrl, "Abrir a linha na planilha: " + rowUrl);
  return lines.join("\n");
}

function sanitize_(value) {
  return String(value || "").replace(/[<>]/g, "").replace(/\s+/g, " ").trim().slice(0, 500);
}

function sanitizePhone_(value) {
  return sanitize_(value).replace(/[^\d()+\-\s]/g, "").slice(0, 32);
}

// Impede que um texto começando com =, +, - ou @ vire fórmula na planilha.
function sheetValue_(value) {
  const text = String(value || "");
  return /^[=+\-@]/.test(text) ? "'" + text : text;
}

function escapeHtml_(value) {
  return String(value || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function jsonResponse_(payload) {
  return ContentService.createTextOutput(JSON.stringify(payload)).setMimeType(ContentService.MimeType.JSON);
}

// ───────────────────────── Lembrete semanal de leads ─────────────────────────
// Todo sábado às 10h, envia a lista de leads pendentes com um botão que abre uma página
// (Atualizar.html) onde o Status e o Valor do Orçamento são preenchidos sem abrir a planilha.
// Pendente = Status em branco, "Orçamento Enviado" ou "Fechado" sem valor.
// "Não Fechou" e "Lead Desqualificado" nunca entram na lista.

// Execute uma vez no editor: cria a chave secreta do link e o gatilho de sábado às 10h.
function configurarLembrete() {
  chaveLeads_();
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === "enviarLembreteSemanal") ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger("enviarLembreteSemanal").timeBased()
    .onWeekDay(ScriptApp.WeekDay.SATURDAY).atHour(10).create();
  console.log("Gatilho criado: sábado, 10h. Link da página: " + linkPaginaLeads_());
}

function enviarLembreteSemanal() {
  const leads = leadsPendentes_();
  if (!leads.length) {
    console.log("Nenhum lead pendente: lembrete não enviado.");
    return;
  }
  const link = linkPaginaLeads_();
  const sheetUrl = "https://docs.google.com/spreadsheets/d/" + CONFIG.SPREADSHEET_ID + "/edit#gid=" + getLeadSheet_().getSheetId();
  const subject = "📋 " + CONFIG.BRAND_NAME + ": " + leads.length + (leads.length === 1 ? " lead para atualizar" : " leads para atualizar") + " esta semana";

  const rows = leads.map(function (l) {
    return "<tr>" + [l.nome, l.servico || "—", l.data || "—", l.status || "Sem status"].map(function (v, i) {
      return '<td style="border-bottom:1px solid #eee;padding:8px 12px 8px 0' + (i === 0 ? ";font-weight:bold" : "") + '">' + escapeHtml_(v) + "</td>";
    }).join("") + "</tr>";
  }).join("");

  const html = '<div style="font-family:Arial,sans-serif;color:#111;line-height:1.5;max-width:560px">' +
    "<h2 style=\"margin:0 0 8px\">Bom dia! Hora de atualizar os leads 👷</h2>" +
    "<p>Estes clientes ainda estão sem <b>status</b> ou sem <b>valor do orçamento</b>. Leva 1 minuto: toque no botão, escolha o status de cada um e digite o valor.</p>" +
    '<p style="margin:24px 0"><a href="' + link + '" style="background:#1a73e8;color:#fff;font-weight:bold;font-size:17px;padding:14px 24px;border-radius:8px;text-decoration:none;display:inline-block">Atualizar meus leads</a></p>' +
    '<table cellspacing="0" style="border-collapse:collapse;font-size:14px">' +
    '<tr><th align="left" style="padding:6px 12px 6px 0">Cliente</th><th align="left" style="padding:6px 12px 6px 0">Serviço</th><th align="left" style="padding:6px 12px 6px 0">1º contato</th><th align="left" style="padding:6px 0">Status atual</th></tr>' +
    rows + "</table>" +
    '<p style="color:#666;font-size:13px;margin-top:24px">Prefere a planilha? <a href="' + sheetUrl + '">Abrir a planilha</a></p>' +
    "</div>";

  const plain = ["Hora de atualizar os leads.", "", "Atualize aqui: " + link, ""]
    .concat(leads.map(function (l) { return "- " + l.nome + " · " + (l.servico || "—") + " · " + (l.data || "—") + " · " + (l.status || "Sem status"); }))
    .concat(["", "Planilha: " + sheetUrl]).join("\n");

  MailApp.sendEmail({
    to: CONFIG.LEMBRETE_RECIPIENTS.join(","),
    subject: subject,
    body: plain,
    htmlBody: html,
    name: CONFIG.BRAND_NAME + " Leads",
  });
  console.log("Lembrete enviado para " + CONFIG.LEMBRETE_RECIPIENTS.join(", ") + " com " + leads.length + " leads.");
}

function leadsPendentes_() {
  const sheet = getLeadSheet_();
  const values = sheet.getDataRange().getValues();
  if (values.length < 2) return [];
  const col = colunas_(values[0]);
  const out = [];
  for (let i = 1; i < values.length; i++) {
    const r = values[i];
    const nome = String(r[col["Nome"]] || "").trim();
    const telefone = String(r[col["Telefone"]] || "").trim();
    if (!nome && !telefone) continue;
    const status = String(r[col["Status"]] || "").trim();
    const valor = r[col["Valor do Orçamento"]];
    const semValor = valor === "" || valor === null;
    const pendente = !status || status === "Orçamento Enviado" || (status === "Fechado" && semValor);
    if (!pendente) continue;
    const data = r[col["1º contato"]];
    out.push({
      row: i + 1,
      id: String(r[col["ID"]] || "").trim(),
      nome: nome || "Sem nome",
      telefone: telefone,
      servico: String(r[col["Serviço"]] || "").trim(),
      bairro: String(r[col["Bairro"]] || "").trim(),
      data: data instanceof Date ? Utilities.formatDate(data, "America/Sao_Paulo", "dd/MM/yyyy") : String(data || "").trim(),
      status: status,
      valor: semValor ? "" : (typeof valor === "number" ? valor : String(valor)),
      obs: String(r[col["Observação"]] || "").trim(),
    });
  }
  return out;
}

// Mapa nome do cabeçalho → índice (0-based). Falha se faltar coluna essencial.
function colunas_(headerRow) {
  const headers = headerRow.map(function (h) { return String(h).trim(); });
  const col = {};
  ["Nome", "Telefone", "Status", "Valor do Orçamento", "1º contato", "Serviço", "Bairro", "Observação", "ID"].forEach(function (h) {
    const idx = headers.indexOf(h);
    if (idx < 0) throw new Error("Coluna não encontrada na aba: " + h);
    col[h] = idx;
  });
  return col;
}

function chaveLeads_() {
  const props = PropertiesService.getScriptProperties();
  let key = props.getProperty("LEADS_KEY");
  if (!key) {
    key = Utilities.getUuid().replace(/-/g, "");
    props.setProperty("LEADS_KEY", key);
  }
  return key;
}

function chaveValida_(k) {
  const key = PropertiesService.getScriptProperties().getProperty("LEADS_KEY");
  return !!key && String(k || "") === key;
}

function linkPaginaLeads_() {
  return CONFIG.WEBAPP_URL + "?p=leads&k=" + encodeURIComponent(chaveLeads_());
}

function paginaLeads_(k) {
  if (!chaveValida_(k)) {
    return HtmlService.createHtmlOutput('<p style="font-family:Arial,sans-serif;padding:24px">Link inválido. Use o botão do e-mail semanal.</p>')
      .setTitle("GL Gesso · Leads").addMetaTag("viewport", "width=device-width, initial-scale=1");
  }
  const t = HtmlService.createTemplateFromFile("Atualizar");
  // "<" escapado para o JSON não fechar a tag <script> da página.
  t.dadosJson = JSON.stringify({ chave: k, status: STATUS_OPTIONS, leads: leadsPendentes_() }).replace(/</g, "\\u003c");
  return t.evaluate().setTitle("GL Gesso · Atualizar leads").addMetaTag("viewport", "width=device-width, initial-scale=1");
}

// Chamada pela página via google.script.run. Grava só Status, Valor do Orçamento e Observação.
// A Observação chega pré-preenchida na página, então o texto do campo substitui o da célula.
function salvarLead(chave, ref, status, valorTexto, obsTexto) {
  if (!chaveValida_(chave)) throw new Error("Link inválido.");
  if (STATUS_OPTIONS.indexOf(status) < 0) throw new Error("Escolha um status.");
  const valor = parseValor_(valorTexto);
  if (valor === null) throw new Error("Valor inválido. Digite só números, ex.: 1500");
  const obs = String(obsTexto || "").replace(/\s+/g, " ").trim().slice(0, 2000);

  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const sheet = getLeadSheet_();
    const values = sheet.getDataRange().getValues();
    const col = colunas_(values[0]);
    let row = -1;
    if (ref.id) {
      for (let i = 1; i < values.length; i++) {
        if (String(values[i][col["ID"]]).trim() === ref.id) { row = i + 1; break; }
      }
    } else {
      // Lead sem ID (entrou pelo WhatsApp): usa a linha, conferindo o nome.
      const r = values[ref.row - 1];
      const nome = r ? (String(r[col["Nome"]] || "").trim() || "Sem nome") : "";
      if (r && !String(r[col["ID"]] || "").trim() && nome === ref.nome) row = ref.row;
    }
    if (row < 0) throw new Error("Lead não encontrado. A planilha mudou: recarregue a página.");

    sheet.getRange(row, col["Status"] + 1).setValue(status);
    if (valor !== "") {
      sheet.getRange(row, col["Valor do Orçamento"] + 1).setValue(valor).setNumberFormat('"R$" #,##0');
    }
    sheet.getRange(row, col["Observação"] + 1).setValue(sheetValue_(obs));
    SpreadsheetApp.flush();
    return { ok: true, row: row };
  } finally {
    lock.releaseLock();
  }
}

// "1500", "1.500", "R$ 1.500,50" → número; vazio → ""; texto inválido → null.
function parseValor_(texto) {
  let s = String(texto || "").replace(/[^\d.,]/g, "");
  if (!s) return "";
  if (s.indexOf(",") >= 0) s = s.replace(/\./g, "").replace(",", ".");
  else if (/^\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, "");
  const n = Number(s);
  return isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : null;
}
