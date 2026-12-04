const channel = "wall-studio-drive-v1";
const limit = 10000000;
const drive = "https://www.googleapis.com/drive/v3/files";
let pickerPromise;
function loadPicker() {
  if (!pickerPromise) pickerPromise = new Promise((resolve, reject) => {
    const load = () => window.gapi.load("picker", { callback: resolve, onerror: reject, timeout: 12000, ontimeout: reject });
    if (window.gapi) return load();
    const script = document.createElement("script");
    script.src = "https://apis.google.com/js/api.js";
    script.onload = load;
    script.onerror = reject;
    document.head.append(script);
  }).catch(() => { pickerPromise = null; throw new Error("구글 파일 선택기를 열지 못했습니다."); });
  return pickerPromise;
}
async function api(action) {
  const result = await fetch("/api/wall-drive", action ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action }), cache: "no-store" } : { cache: "no-store" });
  const data = await result.json();
  if (!result.ok) throw new Error(data.error || "드라이브 요청에 실패했습니다.");
  return data;
}
async function authorized(url, access, options = {}) {
  const response = await fetch(url, { ...options, cache: "no-store", headers: { ...options.headers, Authorization: "Bearer " + access } });
  if (!response.ok) {
    if (response.status === 412) throw new Error("다른 창에서 수정했습니다. 도면을 다시 열어 주세요.");
    throw new Error("구글 드라이브 요청 실패 (" + response.status + "). 연결 계정과 파일 권한을 확인하세요.");
  }
  return response;
}
function chooseFile(grant) {
  return new Promise(resolve => {
    const picker = window.google.picker;
    const view = new picker.DocsView(picker.ViewId.DOCS).setIncludeFolders(true).setSelectFolderEnabled(false);
    const box = new picker.PickerBuilder().addView(view).setOAuthToken(grant.access)
      .setDeveloperKey(grant.pickerKey).setAppId(grant.appId).setOrigin(location.origin)
      .setTitle("월스튜디오 도면 열기 (.json)").setLocale("ko").setCallback(data => {
        if (data.action === picker.Action.PICKED) { box.dispose(); resolve(data.docs[0]); }
        if (data.action === picker.Action.CANCEL) { box.dispose(); resolve(null); }
      }).build();
    box.setVisible(true);
  });
}

export function mountDrive(frame, origin) {
  const dialog = document.createElement("dialog");
  dialog.style.cssText = "position:fixed;inset:0;margin:auto;padding:22px;width:min(420px,94vw);border:1px solid #ccc;border-radius:12px;color:#172432;background:white";
  document.body.append(dialog);
  const fileMap = new Map();
  let active, pendingFile, disposed = false, busy = false;
  const send = (action, extra = {}) => frame.contentWindow?.postMessage({ channel, action, requestId: active?.requestId, ...extra }, origin);
  const enable = () => send("enable");
  frame.addEventListener("load", enable);
  enable();
  function button(label, action) {
    const b = document.createElement("button");
    b.type = "button"; b.textContent = label;
    b.style.cssText = "display:block;width:100%;text-align:left;padding:9px 4px;border-bottom:1px solid #ddd";
    b.onclick = async () => {
      if (busy) return;
      busy = true;
      b.disabled = true;
      try { await action(); } catch (err) { if (!disposed) status.textContent = err.message || "요청에 실패했습니다."; }
      finally { b.disabled = false; busy = false; }
    };
    dialog.append(b);
  }
  const status = document.createElement("p");
  status.setAttribute("role", "status");
  function title(label) {
    dialog.replaceChildren();
    const heading = document.createElement("h2");
    heading.style.cssText = "font-size:18px;font-weight:bold;margin:0 0 6px";
    heading.textContent = label;
    status.textContent = "";
    dialog.append(heading, status);
    if (!dialog.open) dialog.showModal();
  }
  function close() { if (dialog.open) dialog.close(); }
  async function readFile(file, grant) {
    const url = drive + "/" + encodeURIComponent(file.id);
    const headers = file.resourceKey ? { "X-Goog-Drive-Resource-Keys": file.id + "/" + file.resourceKey } : {};
    const metaResponse = await authorized(url + "?fields=id,name,size,version,trashed&supportsAllDrives=true", grant.access, { headers });
    const meta = await metaResponse.json();
    if (meta.trashed || !meta.size || Number(meta.size) > limit || !/\.json$/i.test(meta.name)) throw new Error("10MB 이하의 월스튜디오 JSON 도면을 선택하세요.");
    const media = await authorized(url + "?alt=media&supportsAllDrives=true", grant.access, { headers });
    const drawing = await media.text();
    if (new Blob([drawing]).size > limit) throw new Error("10MB 이하의 도면을 선택하세요.");
    pendingFile = { id: file.id, version: meta.version, etag: metaResponse.headers.get("etag"), email: grant.email, headers };
    send("load", { drawing });
    close();
  }
  async function openDrive(grant) {
    if (grant.pickerKey) {
      await loadPicker();
      close();
      let file;
      try { file = await chooseFile(grant); }
      finally { if (!disposed && !dialog.open) dialog.showModal(); }
      if (file && !disposed) await readFile(file, grant);
      return;
    }
    title("연결된 드라이브의 도면");
    status.textContent = "월스튜디오에서 저장한 도면입니다. 전체 드라이브 선택기에는 Google Picker 키가 필요합니다.";
    let pageToken;
    do {
      const params = new URLSearchParams({ q: "trashed=false and mimeType='application/json'", fields: "nextPageToken,files(id,name,resourceKey)", orderBy: "modifiedTime desc", pageSize: "100" });
      if (pageToken) params.set("pageToken", pageToken);
      const page = await (await authorized(drive + "?" + params, grant.access)).json();
      for (const file of page.files || []) button(file.name, () => readFile(file, grant));
      pageToken = page.nextPageToken;
    } while (pageToken && !disposed);
    button("닫기", close);
  }
  async function saveDrive(grant) {
    const drawing = JSON.parse(active.drawing);
    if (!drawing.documentId || !Array.isArray(drawing.walls)) throw new Error("도면 형식을 확인해 주세요.");
    const bytes = new Blob([active.drawing], { type: "application/json" });
    if (bytes.size > limit) throw new Error("드라이브 저장은 10MB 이하 도면을 지원합니다.");
    const key = grant.email + ":" + drawing.documentId;
    let target = fileMap.get(key);
    const name = (drawing.name || "월스튜디오 도면").replace(/\.json$/i, "") + ".json";
    if (target?.version) {
      const url = drive + "/" + encodeURIComponent(target.id) + "?fields=version&supportsAllDrives=true";
      const latest = await authorized(url, grant.access, { headers: target.headers });
      if ((await latest.json()).version !== target.version) throw new Error("파일이 변경되었습니다. 드라이브에서 다시 열어 주세요.");
    }
    if (!target) {
      const ids = await (await authorized(drive + "/generateIds?count=1&space=drive", grant.access)).json();
      target = { id: ids.ids[0], email: grant.email, headers: {} };
      fileMap.set(key, target);
    }
    const update = Boolean(target.version);
    const metadata = update ? { name } : { id: target.id, name, mimeType: "application/json" };
    const boundary = "wall_" + crypto.randomUUID();
    const body = new Blob(["--" + boundary + "\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n", JSON.stringify(metadata), "\r\n--" + boundary + "\r\nContent-Type: application/json\r\n\r\n", bytes, "\r\n--" + boundary + "--"]);
    const upload = "https://www.googleapis.com/upload/drive/v3/files" + (update ? "/" + encodeURIComponent(target.id) : "");
    const headers = { ...target.headers, "Content-Type": "multipart/related; boundary=" + boundary };
    if (update && target.etag) headers["If-Match"] = target.etag;
    const written = await authorized(upload + "?uploadType=multipart&fields=id,version&supportsAllDrives=true", grant.access, { method: update ? "PATCH" : "POST", headers, body });
    const file = await written.json();
    fileMap.set(key, { ...target, version: file.version, etag: written.headers.get("etag") });
    title("드라이브에 저장했습니다");
    status.textContent = grant.email + " · " + name;
    button("닫기", close);
  }
  async function menu(autoOpen = false) {
    const snapshot = active;
    title(active.action === "open" ? "도면 열기" : "도면 저장");
    const isOpen = active.action === "open";
    button(isOpen ? "내 PC에서 열기" : "내 PC에 저장", () => { close(); send(isOpen ? "local-open" : "local-save"); });
    button("닫기", close);
    const info = await api();
    if (disposed || active !== snapshot) return;
    status.textContent = info.email || "이 ERP 아이디에 사용할 구글 드라이브를 연결하세요.";
    if (info.email) {
      button(isOpen ? "구글 드라이브에서 열기" : "구글 드라이브에 저장", async () => {
        const grant = await api("token");
        if (isOpen) await openDrive(grant); else await saveDrive(grant);
      });
      button("드라이브 연결 해제", async () => {
        if (!confirm(info.email + " 연결을 해제할까요? 드라이브에 저장한 파일은 유지됩니다.")) return;
        await api("disconnect"); fileMap.clear(); await menu();
      });
      if (autoOpen && isOpen) {
        busy = true;
        try { await openDrive(await api("token")); } finally { busy = false; }
      }
    } else {
      button("구글 드라이브 연결", async () => {
        const popup = window.open("about:blank", "_blank");
        if (!popup) throw new Error("브라우저에서 팝업을 허용해 주세요.");
        popup.opener = null;
        try { popup.location.replace((await api("connect")).url); }
        catch (error) { popup.close(); throw error; }
        status.textContent = "구글 승인 후 연결 확인을 누르세요.";
      });
      button("연결 확인", () => menu(true));
    }
  }
  function receive(event) {
    const m = event.data;
    if (event.source !== frame.contentWindow || event.origin !== origin || m?.channel !== channel) return;
    if (m.action === "ready") { enable(); return; }
    if (m.action === "loaded" && pendingFile && active?.requestId === m.requestId) {
      fileMap.set(pendingFile.email + ":" + m.documentId, pendingFile); pendingFile = null; return;
    }
    if (busy || !["open", "save"].includes(m.action) || typeof m.requestId !== "string") return;
    if (m.action === "save" && typeof m.drawing !== "string") return;
    active = m; pendingFile = null;
    menu(true).catch(error => { status.textContent = error.message; });
  }
  window.addEventListener("message", receive);
  return () => { disposed = true; window.removeEventListener("message", receive); frame.removeEventListener("load", enable); dialog.remove(); };
}
