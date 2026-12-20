/*
 * Графики платежей из Uysot для импорта в Oson Uy (npm run import:uysot).
 *
 * В Excel-выгрузках Uysot графиков нет, поэтому их скачивает этот скрипт.
 * 1. Войдите в app.uysot.uz под администратором компании.
 * 2. Откройте консоль браузера (F12 → Console), вставьте этот файл целиком
 *    и нажмите Enter.
 * 3. Скачается uysot-schedules.json. Положите его в папку с Excel-выгрузками.
 *    Если файл не скачался, выполните в консоли copy(window.__uysotSchedules)
 *    и сохраните вставленный текст в uysot-schedules.json.
 *
 * Скрипт только читает данные: список договоров и графики по каждому
 * неотменённому договору. В Uysot ничего не меняется. Персональных данных
 * клиентов в файле нет: номер договора, дата, ЖК, блок, квартира, суммы.
 */
(async () => {
  const API = 'https://service.app.uysot.uz/v1';
  let token = localStorage.getItem('token') || '';
  try {
    const j = JSON.parse(token);
    token =
      typeof j === 'string'
        ? j
        : j.accessToken || j.access_token || j.token || token;
  } catch {
    // токен хранится строкой
  }
  if (!token) throw new Error('Нет входа в Uysot: войдите и запустите снова');
  const headers = { Authorization: `Bearer ${token}` };

  const contracts = [];
  for (let page = 1; ; page++) {
    const r = await fetch(`${API}/contract/filter`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ page: String(page), size: '500' }),
    });
    if (!r.ok) throw new Error(`Список договоров: HTTP ${r.status}`);
    const j = await r.json();
    contracts.push(...j.data.data);
    if (page >= j.data.totalPages) break;
  }

  const todo = contracts.filter((c) => c.status !== 'CANCELLED');
  const items = [];
  const failed = [];
  let next = 0;
  let done = 0;
  const worker = async () => {
    while (next < todo.length) {
      const c = todo[next++];
      for (let attempt = 1; attempt <= 3; attempt++) {
        try {
          const r = await fetch(
            `${API}/contract/${c.id}/monthly-payment/ACTIVE`,
            { headers },
          );
          if (!r.ok) throw new Error(`HTTP ${r.status}`);
          const versions = (await r.json()).data || [];
          const active =
            versions.find((v) => v.status === 'ACTIVE') || versions[0];
          const flat = (c.flats && c.flats[0]) || {};
          items.push({
            id: c.id,
            number: c.number,
            created: c.createdDate,
            complex: flat.houseName || '',
            block: flat.buildingName || '',
            flat: String(flat.flatNumber ?? ''),
            amount: c.residue,
            status: c.status,
            rows: (active ? active.monthlyPaymentPartDtos : []).map((p) => {
              const [d, m, y] = p.date.split('.');
              return [
                `${y}-${m}-${d}`,
                p.amount,
                p.type === 'PREPAYMENT' ? 'initial' : 'monthly',
              ];
            }),
          });
          break;
        } catch (e) {
          if (attempt === 3)
            failed.push(`${c.number} (id ${c.id}): ${e.message}`);
          else await new Promise((res) => setTimeout(res, 800 * attempt));
        }
      }
      if (++done % 50 === 0) console.log(`Графики: ${done} из ${todo.length}`);
    }
  };
  await Promise.all(Array.from({ length: 5 }, worker));

  const file = {
    source: 'uysot-api',
    fetchedAt: new Date().toISOString(),
    contracts: contracts.length,
    items,
    failed,
  };
  window.__uysotSchedules = JSON.stringify(file);
  const a = document.createElement('a');
  a.href = URL.createObjectURL(
    new Blob([window.__uysotSchedules], { type: 'application/json' }),
  );
  a.download = 'uysot-schedules.json';
  document.body.appendChild(a);
  a.click();
  a.remove();
  console.log(
    `Готово: графиков ${items.length} из ${todo.length}, ошибок ${failed.length}`,
    failed,
  );
})();
