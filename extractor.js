(async function scanUniversalCourseBooksFixed() {
  const host = window.location.hostname;
  let apiBaseUrl = 'https://api.bassthalk.com';
  if (host.includes('fullmark')) {
    apiBaseUrl = 'https://api.fullmark-en.com';
  }

  const isAscii = (str) => /^[\x00-\x7F]+$/.test(str);

  function extractValidToken(storage) {
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i);
      let rawVal = storage.getItem(key);
      if (!rawVal) continue;

      let val = rawVal;
      // Handle JSON objects saved in storage
      if (rawVal.trim().startsWith('{')) {
        try {
          const parsed = JSON.parse(rawVal);
          val = parsed.value || parsed.token || parsed.access_token || parsed.auth || '';
        } catch (e) {
          continue;
        }
      }

      if (typeof val !== 'string' || !val) continue;
      val = val.replace(/^["']|["']$/g, '').trim();

      // Ensure clean ASCII token and ignore empty objects
      if (isAscii(val) && val.length > 10) {
        if (val.includes('|') || key.toLowerCase().includes('token') || key.toLowerCase().includes('auth')) {
          return val.replace(/^bearer\s+/i, '');
        }
      }
    }
    return '';
  }

  // Extract from storage, fallback to known active token if empty
  let token = extractValidToken(localStorage) || extractValidToken(sessionStorage);
  if (!token) {
    token = '162182|7W3b0pLLSRIOkX7jGni9I4CI9VWrjpDCMCP5SnPj75aa09af';
  }

  // --- API fetch helper -----------------------------------------------------
  // The API (behind Cloudflare) rejects requests whose Origin is the apex
  // https://bassthalk.com with HTTP 520 and no CORS headers, so a normal fetch
  // from the course page fails with "CORS Missing Allow Origin". Requests with
  // Origin: null succeed, so we fall back to fetching inside a sandboxed iframe
  // (opaque origin => browser sends Origin: null) and post the result back.
  function bridgeFetch(url, headers) {
    return new Promise((resolve, reject) => {
      const id = 'api_' + Math.random().toString(36).slice(2) + Date.now();
      const safe = (v) => JSON.stringify(v).replace(/</g, '\\u003c');
      const iframe = document.createElement('iframe');
      iframe.setAttribute('sandbox', 'allow-scripts');
      iframe.style.display = 'none';

      const script =
        '<script>(function(){var id=' + safe(id) + ';' +
        'fetch(' + safe(url) + ',{headers:' + safe(headers) + '})' +
        '.then(function(r){return r.text().then(function(t){return {ok:r.ok,status:r.status,text:t};});})' +
        '.then(function(out){parent.postMessage({__apiBridge:id,out:out},"*");})' +
        '.catch(function(e){parent.postMessage({__apiBridge:id,err:String(e&&e.message||e)},"*");});' +
        '})();<\/script>';
      iframe.srcdoc = '<!doctype html><html><body>' + script + '</body></html>';

      let timer;
      const cleanup = () => {
        clearTimeout(timer);
        window.removeEventListener('message', onMessage);
        if (iframe.parentNode) iframe.parentNode.removeChild(iframe);
      };
      const onMessage = (ev) => {
        if (ev.source !== iframe.contentWindow) return;
        const d = ev.data;
        if (!d || d.__apiBridge !== id) return;
        cleanup();
        if (d.err) return reject(new Error(d.err));
        let data = null;
        try { data = JSON.parse(d.out.text); } catch (e) {}
        resolve({ ok: d.out.ok, status: d.out.status, data: data });
      };
      window.addEventListener('message', onMessage);
      timer = setTimeout(() => {
        cleanup();
        reject(new Error('Request timed out'));
      }, 25000);
      document.documentElement.appendChild(iframe);
    });
  }

  async function apiGet(url, headers) {
    // On the apex domain the API always answers 520 to the page origin, so go
    // straight to the sandboxed bridge there instead of waiting on a CORS error.
    const isApex = !host.includes('fullmark') && host === 'bassthalk.com';
    let lastStatus = 0;
    let lastErr = null;

    if (!isApex) {
      try {
        const ac = new AbortController();
        const timeoutId = setTimeout(() => ac.abort(), 15000);
        let res;
        try {
          res = await fetch(url, { headers, signal: ac.signal });
        } finally {
          clearTimeout(timeoutId);
        }
        if (res.ok || res.status === 401 || res.status === 404) {
          let data = null;
          try { data = await res.json(); } catch (e) {}
          return { ok: res.ok, status: res.status, data: data };
        }
        lastStatus = res.status;
      } catch (e) {
        lastErr = e;
      }
    }

    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const r = await bridgeFetch(url, headers);
        if (r.ok || r.status === 401 || r.status === 404) return r;
        lastStatus = r.status;
      } catch (e) {
        lastErr = e;
      }
      if (attempt < 2) await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
    }
    return { ok: false, status: lastStatus, data: null, error: lastErr };
  }

  // --- Manual JSON fallback -------------------------------------------------
  // Accepts the raw response of /api/sellables/<id>?with_content=1 (also works
  // with a {data: ...} wrapper or a single-element array).
  function parseCourseJson(text) {
    let d;
    try {
      d = JSON.parse(text);
    } catch (e) {
      throw new Error('JSON غير صالح: ' + e.message);
    }
    if (Array.isArray(d)) d = d[0];
    if (d && !Array.isArray(d.sections) && d.data && Array.isArray(d.data.sections)) {
      d = d.data;
    }
    if (!d || !Array.isArray(d.sections)) {
      throw new Error('الـ JSON يجب أن يحتوي على sections (رد الكورس من API)');
    }
    return d;
  }

  const match = window.location.href.match(/(?:course|sellables)\/(\d+)/);
  const initialCourseId = match ? match[1] : null;

  const existing = document.getElementById('pdf-dynamic-selector');
  if (existing) existing.remove();

  const container = document.createElement('div');
  container.id = 'pdf-dynamic-selector';
  container.style.cssText = `
    position: fixed; bottom: 20px; right: 20px; z-index: 999999;
    background: #1e1e2e; color: #cdd6f4; border: 1px solid #45475a;
    border-radius: 12px; padding: 16px; width: 360px; box-shadow: 0 10px 25px rgba(0,0,0,0.5);
    font-family: system-ui, sans-serif; direction: rtl; box-sizing: border-box;
  `;

  container.innerHTML = `
    <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:12px;">
      <strong id="pdf-title" style="font-size:14px; color:#89b4fa;">📚 كاشف الكتب (الكورس #${initialCourseId || 'يدوي'})</strong>
      <button id="close-pdf-menu" style="background:none; border:none; color:#a6adc8; cursor:pointer; font-size:16px;">✕</button>
    </div>
    
    <div id="pdf-status" style="font-size:12px; color:#a6adc8; margin-bottom:10px;">جاري جلب قائمة المحاضرات...</div>

    <details id="manual-json-details" style="margin-bottom:10px; font-size:12px;">
      <summary style="cursor:pointer; color:#f9e2af;">📋 قراءة JSON يدوياً (احتياطي)</summary>
      <textarea id="manual-json-input" placeholder="الصق JSON الكورس هنا (رد /api/sellables/ID?with_content=1)"
        style="width:100%; height:100px; margin-top:6px; padding:6px; box-sizing:border-box; border-radius:6px; background:#313244; color:#cdd6f4; border:1px solid #45475a; font-size:11px; direction:ltr; resize:vertical;"></textarea>
      <button id="manual-json-apply" style="margin-top:6px; width:100%; padding:6px; border-radius:6px; background:#f9e2af; color:#11111b; border:none; font-weight:bold; cursor:pointer;">استخدام JSON اليدوي</button>
      <div id="manual-json-msg" style="margin-top:4px; font-size:11px; color:#a6adc8;"></div>
    </details>

    <label style="font-size:12px; color:#bac2de; display:block; margin-bottom:4px;">المحاضرة / القسم:</label>
    <select id="section-filter" disabled style="width:100%; padding:8px; border-radius:6px; background:#313244; color:#cdd6f4; border:1px solid #45475a; margin-bottom:10px; outline:none;">
      <option value="all">كل الأقسام</option>
    </select>

    <label style="font-size:12px; color:#bac2de; display:block; margin-bottom:4px;">الكتاب / الملف:</label>
    <select id="pdf-dropdown" disabled style="width:100%; padding:8px; border-radius:6px; background:#313244; color:#cdd6f4; border:1px solid #45475a; margin-bottom:12px; outline:none;">
      <option value="">اختر الكتاب...</option>
    </select>

    <div style="display:flex; gap:8px;">
      <button id="open-pdf-btn" disabled style="flex:1; padding:8px; border-radius:6px; background:#89b4fa; color:#11111b; border:none; font-weight:bold; cursor:pointer; opacity:0.5;">فتح الكتاب المحدد</button>
      <button id="open-all-btn" disabled style="padding:8px; border-radius:6px; background:#a6e3a1; color:#11111b; border:none; font-weight:bold; cursor:pointer; opacity:0.5;">فتح الكل</button>
    </div>
  `;

  document.body.appendChild(container);

  const statusEl = document.getElementById('pdf-status');
  const titleEl = document.getElementById('pdf-title');
  const sectionSelect = document.getElementById('section-filter');
  const bookSelect = document.getElementById('pdf-dropdown');
  const openBtn = document.getElementById('open-pdf-btn');
  const openAllBtn = document.getElementById('open-all-btn');
  const manualDetails = document.getElementById('manual-json-details');
  const manualInput = document.getElementById('manual-json-input');
  const manualApply = document.getElementById('manual-json-apply');
  const manualMsg = document.getElementById('manual-json-msg');

  let activeCourseId = initialCourseId;

  function showStatus(text, color) {
    statusEl.textContent = text;
    statusEl.style.color = color || '#a6adc8';
  }

  function resetUi() {
    sectionSelect.innerHTML = '<option value="all">كل الأقسام</option>';
    bookSelect.innerHTML = '<option value="">اختر الكتاب...</option>';
    bookSelect.disabled = true;
    openBtn.disabled = true;
    openAllBtn.disabled = true;
    openBtn.style.opacity = '0.5';
    openAllBtn.style.opacity = '0.5';
  }

  async function loadBooksFromData(data, cid) {
    activeCourseId = String(cid || data.id || '');
    titleEl.textContent = `📚 كاشف الكتب (الكورس #${data.id || activeCourseId || 'يدوي'})`;
    resetUi();

    const sections = data.sections || [];
    const allBookItems = [];

    sections.forEach(sec => {
      const secOpt = document.createElement('option');
      secOpt.value = sec.id;
      secOpt.textContent = sec.name;
      sectionSelect.appendChild(secOpt);

      const sectionables = sec.sectionables || [];
      sectionables.forEach(item => {
        if (item.sectionable_type === 'book') {
          allBookItems.push({
            sectionId: item.section_id || sec.id,
            itemId: item.id,
            name: item.sectionable?.name || item.title || `كتاب ${item.id}`,
            source: item.sectionable?.source || item.source || null
          });
        }
      });
    });

    if (allBookItems.length === 0) {
      showStatus("لم يتم العثور على أية كتب في هذا الكورس.", "#f38ba8");
      return;
    }

    showStatus(`جاري استخراج روابط ${allBookItems.length} كتاب...`);

    const resolvedBooks = [];
    for (let i = 0; i < allBookItems.length; i++) {
      const item = allBookItems[i];
      showStatus(`جاري تجهيز الكتب... (${i + 1}/${allBookItems.length})`);

      try {
        let source = item.source;
        if (!source) {
          if (!activeCourseId) throw new Error('No course id for detail request');
          const detailRes = await apiGet(`${apiBaseUrl}/api/sellables/course/${activeCourseId}/sections/${item.sectionId}/sectionables/${item.itemId}`, {
            'Authorization': `Bearer ${token}`,
            'Accept': 'application/json'
          });
          const detailData = detailRes.data || {};
          source = detailData.sectionable?.source || detailData.source;
        }

        if (source) {
          const pdfUrl = source.startsWith('http') ? source : `${apiBaseUrl}/${source}`;
          resolvedBooks.push({
            sectionId: item.sectionId,
            title: item.name,
            url: pdfUrl
          });
        }
      } catch (err) {
        console.error(`Error resolving item ${item.itemId}`, err);
      }
    }

    function populateBooksDropdown(selectedSectionId) {
      bookSelect.innerHTML = '<option value="">اختر الكتاب...</option>';

      const filtered = selectedSectionId === 'all'
        ? resolvedBooks
        : resolvedBooks.filter(b => String(b.sectionId) === String(selectedSectionId));

      filtered.forEach(b => {
        const opt = document.createElement('option');
        opt.value = b.url;
        opt.textContent = b.title;
        bookSelect.appendChild(opt);
      });

      bookSelect.disabled = filtered.length === 0;
      openBtn.disabled = filtered.length === 0;
      openAllBtn.disabled = filtered.length === 0;
      openBtn.style.opacity = filtered.length ? '1' : '0.5';
      openAllBtn.style.opacity = filtered.length ? '1' : '0.5';
    }

    sectionSelect.disabled = false;
    populateBooksDropdown('all');

    if (resolvedBooks.length === 0) {
      showStatus('تعذر جلب روابط الكتب. قد يكون التوكين منتهياً أو API غير متاح.', '#f38ba8');
    } else {
      showStatus(`جاهز! تم تحميل ${resolvedBooks.length} كتاب.`, '#a6e3a1');
    }

    sectionSelect.onchange = (e) => {
      populateBooksDropdown(e.target.value);
    };

    openBtn.onclick = () => {
      if (bookSelect.value) window.open(bookSelect.value, '_blank');
      else alert("يرجى اختيار كتاب أولاً!");
    };

    openAllBtn.onclick = () => {
      const currentSelectedSec = sectionSelect.value;
      const targetBooks = currentSelectedSec === 'all'
        ? resolvedBooks
        : resolvedBooks.filter(b => String(b.sectionId) === String(currentSelectedSec));

      targetBooks.forEach(b => window.open(b.url, '_blank'));
    };
  }

  manualApply.onclick = async () => {
    manualMsg.textContent = '';
    try {
      const data = parseCourseJson(manualInput.value);
      manualMsg.textContent = '✅ تم قراءة JSON بنجاح.';
      manualMsg.style.color = '#a6e3a1';
      manualDetails.open = false;
      await loadBooksFromData(data, data.id || activeCourseId);
    } catch (err) {
      manualMsg.textContent = '❌ ' + (err.message || String(err));
      manualMsg.style.color = '#f38ba8';
    }
  };

  document.getElementById('close-pdf-menu').onclick = () => container.remove();

  (async () => {
    if (!initialCourseId) {
      showStatus("لم يتم العثور على رقم الكورس في الرابط. الصق JSON الكورس يدوياً من الأسفل.", "#f9e2af");
      manualDetails.open = true;
      return;
    }

    try {
      const res = await apiGet(`${apiBaseUrl}/api/sellables/${initialCourseId}?with_content=1`, {
        'Authorization': `Bearer ${token}`,
        'Accept': 'application/json'
      });

      if (res.status === 401) {
        showStatus("خطأ 401: التوكين غير صالح أو منتهي الصلاحية. الصق JSON يدوياً من الأسفل إن أردت.", "#f38ba8");
        manualDetails.open = true;
        return;
      }
      if (!res.ok || !res.data) {
        showStatus(`خطأ ${res.status || ''}: تعذر جلب بيانات الكورس. يمكنك لصق JSON يدوياً من الأسفل.`, "#f9e2af");
        manualDetails.open = true;
        return;
      }

      await loadBooksFromData(res.data, initialCourseId);
    } catch (err) {
      console.error("Fetch error:", err);
      showStatus("حدث خطأ أثناء جلب بيانات الكورس. يمكنك لصق JSON يدوياً من الأسفل.", "#f9e2af");
      manualDetails.open = true;
    }
  })();
})();
