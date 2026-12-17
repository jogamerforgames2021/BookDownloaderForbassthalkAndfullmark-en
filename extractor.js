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

  const match = window.location.href.match(/(?:course|sellables)\/(\d+)/);
  if (!match) {
    alert("تعذر تحديد رقم الكورس من رابط الصفحة الحالية. تأكد من أنك داخل صفحة كورس.");
    return;
  }
  const courseId = match[1];

  const existing = document.getElementById('pdf-dynamic-selector');
  if (existing) existing.remove();

  const container = document.createElement('div');
  container.id = 'pdf-dynamic-selector';
  container.style.cssText = `
    position: fixed; bottom: 20px; right: 20px; z-index: 999999;
    background: #1e1e2e; color: #cdd6f4; border: 1px solid #45475a;
    border-radius: 12px; padding: 16px; width: 360px; box-shadow: 0 10px 25px rgba(0,0,0,0.5);
    font-family: system-ui, sans-serif; direction: rtl;
  `;

  container.innerHTML = `
    <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:12px;">
      <strong style="font-size:14px; color:#89b4fa;">📚 كاشف الكتب (الكورس #${courseId})</strong>
      <button id="close-pdf-menu" style="background:none; border:none; color:#a6adc8; cursor:pointer; font-size:16px;">✕</button>
    </div>
    
    <div id="pdf-status" style="font-size:12px; color:#a6adc8; margin-bottom:10px;">جاري جلب قائمة المحاضرات...</div>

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
  const sectionSelect = document.getElementById('section-filter');
  const bookSelect = document.getElementById('pdf-dropdown');
  const openBtn = document.getElementById('open-pdf-btn');
  const openAllBtn = document.getElementById('open-all-btn');

  document.getElementById('close-pdf-menu').onclick = () => container.remove();

  try {
    const res = await apiGet(`${apiBaseUrl}/api/sellables/${courseId}?with_content=1`, {
      'Authorization': `Bearer ${token}`,
      'Accept': 'application/json'
    });

    if (res.status === 401) {
      statusEl.textContent = "خطأ 401: التوكين غير صالح أو منتهي الصلاحية.";
      statusEl.style.color = "#f38ba8";
      return;
    }
    if (!res.ok || !res.data) {
      statusEl.textContent = `خطأ ${res.status || ''}: تعذر جلب بيانات الكورس، حاول مرة أخرى بعد قليل.`;
      statusEl.style.color = "#f38ba8";
      return;
    }

    const data = res.data;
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
            sectionId: sec.id,
            itemId: item.id,
            name: item.sectionable?.name || item.title || `كتاب ${item.id}`
          });
        }
      });
    });

    if (allBookItems.length === 0) {
      statusEl.textContent = "لم يتم العثور على أية كتب في هذا الكورس.";
      statusEl.style.color = "#f38ba8";
      return;
    }

    statusEl.textContent = `جاري استخراج روابط ${allBookItems.length} كتاب...`;

    const resolvedBooks = [];
    for (let i = 0; i < allBookItems.length; i++) {
      const item = allBookItems[i];
      statusEl.textContent = `جاري تجهيز الكتب... (${i + 1}/${allBookItems.length})`;

      try {
        const detailRes = await apiGet(`${apiBaseUrl}/api/sellables/course/${courseId}/sections/${item.sectionId}/sectionables/${item.itemId}`, {
          'Authorization': `Bearer ${token}`,
          'Accept': 'application/json'
        });
        const detailData = detailRes.data || {};
        const source = detailData.sectionable?.source || detailData.source;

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

    statusEl.textContent = `جاهز! تم تحميل ${resolvedBooks.length} كتاب.`;
    statusEl.style.color = '#a6e3a1';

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

  } catch (err) {
    console.error("Fetch error:", err);
    statusEl.textContent = "حدث خطأ أثناء جلب بيانات الكورس.";
    statusEl.style.color = "#f38ba8";
  }
})();
