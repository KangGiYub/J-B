// =========================================================
// [필수 설정] 본인의 ANON KEY(게시 가능 키)만 입력하세요.
// =========================================================
const SUPABASE_URL = 'https://ouakocydhdnzejgggcbh.supabase.co';
const SUPABASE_ANON_KEY = 'sb_publishable_1YLrlWOiF0k7vQ2UeZnMhA_Jyq6jIn7';

const db = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

// 전역 상태 데이터
let itemsData = [];
let staffData = [];
let ordersData = [];
let publicOrdersData = [];
let currentAdminPw = '';
let loggedInStaff = null;
let webhookUrls = { buy: '', sell: '' };
let currentCategory = '전체';
let pendingRealtimeSync = false;

// 초기 실행 및 실시간 구독
document.addEventListener('DOMContentLoaded', async () => {
    restoreStaffSession();
    await fetchAllData();
    subscribeRealtime();

    // 입력 칸에서 포커스가 빠져나갈 때 보류된 실시간 동기화가 있으면 반영
    document.addEventListener('focusout', () => {
        setTimeout(() => {
            if (pendingRealtimeSync && !isEditingInput()) {
                pendingRealtimeSync = false;
                fetchAllData();
            }
        }, 250);
    });
});

// 현재 사용자가 관리자/직원 수정 칸이나 주문 입력 칸을 편집 중인지 감지
function isEditingInput() {
    const active = document.activeElement;
    if (!active) return false;
    const tag = active.tagName;
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') {
        // 관리자 모달이나 직원 모달 내부의 입력 칸을 편집 중이면 실시간 덮어쓰기 차단
        if (active.closest('#admin-dashboard-modal') || active.closest('#staff-work-modal')) {
            return true;
        }
    }
    return false;
}

async function fetchAllData(forceRender = false) {
    const [itemsRes, staffRes, publicOrdersRes] = await Promise.all([
        db.from('jb_items').select('*').order('id', { ascending: true }),
        db.from('jb_staff').select('*').order('is_online', { ascending: false }).order('id', { ascending: true }),
        db.rpc('jb_get_public_orders')
    ]);

    if (itemsRes.data) itemsData = itemsRes.data;
    if (staffRes.data) {
        staffData = staffRes.data;
        if (loggedInStaff) {
            const updatedMe = staffData.find(s => Number(s.id) === Number(loggedInStaff.id));
            if (updatedMe) {
                loggedInStaff.is_online = updatedMe.is_online;
                loggedInStaff.assigned_item = updatedMe.assigned_item;
                loggedInStaff.name = updatedMe.name;
                loggedInStaff.role = updatedMe.role;
            }
        }
    }
    if (publicOrdersRes.data) publicOrdersData = publicOrdersRes.data;

    if (currentAdminPw || loggedInStaff) {
        const ordersRes = await db.from('jb_orders').select('*').order('id', { ascending: false });
        if (ordersRes.data) ordersData = ordersRes.data;
    }

    renderAll(forceRender);
}

function subscribeRealtime() {
    db.channel('jb-holdings-live')
        .on('postgres_changes', { event: '*', schema: 'public', table: 'jb_items' }, () => handleRealtimeEvent())
        .on('postgres_changes', { event: '*', schema: 'public', table: 'jb_staff' }, () => handleRealtimeEvent())
        .on('postgres_changes', { event: '*', schema: 'public', table: 'jb_orders' }, () => handleRealtimeEvent())
        .subscribe();
}

function handleRealtimeEvent() {
    if (isEditingInput()) {
        pendingRealtimeSync = true;
        return;
    }
    fetchAllData(false);
}

function renderAll(forceRender = false) {
    renderPublicItems();
    renderPublicOrders();
    renderPublicStaff();
    renderOrderItemSelect();

    // 입력 칸을 수정 중일 때는 관리/직원 테이블을 덮어쓰지 않아 숫자 사라짐 방지
    if (forceRender || !isEditingInput()) {
        renderAdminItems();
        renderAdminStaffItemOptions();
        renderAdminStaff();
        renderAdminOrders();
        renderStaffWorkDashboard();
    } else {
        pendingRealtimeSync = true;
    }
}

// =========================================================
// 유틸리티: 인벤토리 세트 환산 텍스트 생성
// =========================================================
function formatBundleText(qty, bundleSize) {
    const bSize = Number(bundleSize) || 1;
    if (bSize <= 1) return `${qty.toLocaleString()}개`;
    const sets = Math.floor(qty / bSize);
    const rem = qty % bSize;
    if (sets === 0) return `${rem.toLocaleString()}개 (0세트)`;
    if (rem === 0) return `${sets.toLocaleString()}세트 (${qty.toLocaleString()}개)`;
    return `${sets.toLocaleString()}세트 + ${rem.toLocaleString()}개`;
}

// =========================================================
// 1. 고객용 화면 렌더링 (손님 기준 구매/판매 용어 통일 + 익명 현황판)
// =========================================================
function filterCategory(cat) {
    currentCategory = cat;
    document.querySelectorAll('.cat-btn').forEach(btn => {
        if (btn.textContent.trim() === cat) {
            btn.className = 'cat-btn bg-white text-slate-900 shadow-sm px-3 py-1.5 rounded-md';
        } else {
            btn.className = 'cat-btn text-slate-600 hover:text-slate-900 px-3 py-1.5 rounded-md';
        }
    });
    renderPublicItems();
}

function renderPublicItems() {
    const buyBody = document.getElementById('public-buy-items-body');
    const sellBody = document.getElementById('public-sell-items-body');
    const filtered = currentCategory === '전체'
        ? itemsData
        : itemsData.filter(i => i.category === currentCategory);

    if (filtered.length === 0) {
        buyBody.innerHTML = `<tr><td colspan="5" class="py-6 text-center text-slate-400 text-xs">등록된 품목이 없습니다.</td></tr>`;
        sellBody.innerHTML = `<tr><td colspan="5" class="py-6 text-center text-slate-400 text-xs">등록된 품목이 없습니다.</td></tr>`;
        return;
    }

    // [표 1] 손님 기준: 자원 판매하기 시세판 (손님 -> 회사에 팔기)
    buyBody.innerHTML = filtered.map(item => {
        const bSize = Number(item.bundle_size) || 100;
        const badgeColor = item.status === '준비중'
            ? 'bg-slate-100 text-slate-600 border-slate-200'
            : 'bg-emerald-50 text-emerald-700 border-emerald-200';
        const statusLabel = item.status === '준비중' ? '준비중' : '판매가능';

        return `
            <tr onclick="selectOrderItemAndType(${item.id}, '판매')" class="hover:bg-emerald-50/50 cursor-pointer transition">
                <td class="py-3 px-4 text-xs font-bold text-slate-500">${item.category}</td>
                <td class="py-3 px-4 font-extrabold text-slate-900">${item.name}</td>
                <td class="py-3 px-4 text-center text-xs text-slate-600 font-semibold">${bSize.toLocaleString()}개 / 1세트</td>
                <td class="py-3 px-4 text-right font-extrabold text-emerald-700">${item.buy_price.toLocaleString()}원</td>
                <td class="py-3 px-4 text-center">
                    <span class="text-[11px] font-bold px-2 py-0.5 rounded-full border ${badgeColor}">${statusLabel}</span>
                </td>
            </tr>
        `;
    }).join('');

    // [표 2] 손님 기준: 물품 구매하기 시세판 (회사 -> 손님이 사기)
    sellBody.innerHTML = filtered.map(item => {
        const bSize = Number(item.bundle_size) || 100;
        const badgeColor = item.status === '거래가능' ? 'bg-blue-50 text-blue-700 border-blue-200' :
                           item.status === '재고부족' ? 'bg-amber-50 text-amber-700 border-amber-200' :
                           'bg-slate-100 text-slate-600 border-slate-200';
        const bundleSummary = formatBundleText(item.stock, bSize);

        return `
            <tr onclick="selectOrderItemAndType(${item.id}, '구매')" class="hover:bg-blue-50/50 cursor-pointer transition">
                <td class="py-3 px-4 text-xs font-bold text-slate-500">${item.category}</td>
                <td class="py-3 px-4 font-extrabold text-slate-900">${item.name}</td>
                <td class="py-3 px-4 text-right font-extrabold text-blue-700">${item.sell_price.toLocaleString()}원</td>
                <td class="py-3 px-4 text-right">
                    <div class="font-bold text-slate-900">${item.stock.toLocaleString()}개</div>
                    <div class="text-[11px] text-slate-500">${bundleSummary}</div>
                </td>
                <td class="py-3 px-4 text-center">
                    <span class="text-[11px] font-bold px-2 py-0.5 rounded-full border ${badgeColor}">${item.status}</span>
                </td>
            </tr>
        `;
    }).join('');
}

function renderPublicOrders() {
    const tbody = document.getElementById('public-orders-body');
    if (!tbody) return;

    if (publicOrdersData.length === 0) {
        tbody.innerHTML = `<tr><td colspan="5" class="py-6 text-center text-slate-400">최근 접수된 거래 내역이 없습니다.</td></tr>`;
        return;
    }

    tbody.innerHTML = publicOrdersData.map(ord => {
        const item = itemsData.find(i => i.name === ord.item_name);
        const bSize = item ? (Number(item.bundle_size) || 100) : 100;
        const statusBadge = ord.status === '완료'
            ? 'bg-emerald-100 text-emerald-800'
            : ord.status === '취소'
            ? 'bg-rose-100 text-rose-700'
            : 'bg-amber-100 text-amber-800';

        return `
            <tr>
                <td class="py-3 px-4 font-bold ${ord.order_type === '구매' ? 'text-blue-700' : 'text-emerald-700'}">${ord.order_type}</td>
                <td class="py-3 px-4 font-bold text-slate-800">${ord.display_name}</td>
                <td class="py-3 px-4">
                    <span class="font-bold text-slate-900">${ord.item_name}</span>
                    <span class="text-slate-500 ml-1">(${formatBundleText(ord.quantity, bSize)})</span>
                </td>
                <td class="py-3 px-4 text-right font-extrabold text-slate-900">${ord.total_price.toLocaleString()}원</td>
                <td class="py-3 px-4 text-center">
                    <span class="px-2 py-0.5 rounded-full font-bold text-[11px] ${statusBadge}">${ord.status}</span>
                </td>
            </tr>
        `;
    }).join('');
}

function renderPublicStaff() {
    const list = document.getElementById('public-staff-list');
    const onlineCount = staffData.filter(s => s.is_online).length;
    document.getElementById('online-staff-count').textContent = `${onlineCount}명 근무중`;

    if (staffData.length === 0) {
        list.innerHTML = `<div class="text-center py-6 text-xs text-slate-400">등록된 담당자가 없습니다.</div>`;
        return;
    }

    list.innerHTML = staffData.map(st => `
        <div class="flex items-center justify-between p-3 rounded-xl border ${st.is_online ? 'bg-slate-50 border-slate-200' : 'bg-slate-50/40 border-slate-100 opacity-60'}">
            <div>
                <div class="flex items-center gap-2">
                    <span class="w-2 h-2 rounded-full ${st.is_online ? 'bg-emerald-500' : 'bg-slate-400'}"></span>
                    <span class="font-extrabold text-sm text-slate-900">${st.name}</span>
                    <span class="text-[11px] font-bold text-amber-700 bg-amber-100 px-1.5 py-0.5 rounded">${st.role}</span>
                </div>
                <div class="text-[11px] text-slate-500 mt-0.5">${st.department} · ${st.phone}</div>
            </div>
            <button onclick="copyPhone('${st.phone}')" class="text-xs font-bold bg-white hover:bg-slate-900 hover:text-white text-slate-700 border border-slate-300 px-2.5 py-1.5 rounded-lg transition shadow-sm">
                번호 복사
            </button>
        </div>
    `).join('');
}

function copyPhone(phone) {
    navigator.clipboard.writeText(phone);
    alert(`담당자 연락처 [${phone}] 가 복사되었습니다!`);
}

// =========================================================
// 2. 구매 / 판매 신청서 (세트 빠른 추가 + 익명 체크)
// =========================================================
function renderOrderItemSelect() {
    const select = document.getElementById('order-item-select');
    const prevVal = select.value;
    select.innerHTML = itemsData.map(i => {
        const bSize = Number(i.bundle_size) || 100;
        return `<option value="${i.id}">${i.name} [1세트=${bSize}개] (판매가 ${i.buy_price.toLocaleString()}원 / 구매가 ${i.sell_price.toLocaleString()}원)</option>`;
    }).join('');

    if (prevVal && itemsData.some(i => String(i.id) === String(prevVal))) {
        select.value = prevVal;
    }
    calculateOrderTotal();
}

function selectOrderItemAndType(itemId, orderType) {
    const select = document.getElementById('order-item-select');
    select.value = itemId;

    const radio = document.querySelector(`input[name="orderType"][value="${orderType}"]`);
    if (radio) radio.checked = true;

    calculateOrderTotal();
    document.getElementById('order-form').scrollIntoView({ behavior: 'smooth', block: 'center' });
}

function getSelectedOrderItem() {
    const itemId = document.getElementById('order-item-select').value;
    return itemsData.find(i => String(i.id) === String(itemId));
}

function addBundleQty(setCount) {
    const item = getSelectedOrderItem();
    const bSize = item ? (Number(item.bundle_size) || 100) : 100;
    const qtyInput = document.getElementById('order-qty');
    const currentQty = parseInt(qtyInput.value) || 0;
    const nextQty = (currentQty === 1 && bSize > 1) ? (setCount * bSize) : (currentQty + setCount * bSize);
    qtyInput.value = nextQty;
    calculateOrderTotal();
}

function resetOrderQty() {
    document.getElementById('order-qty').value = 1;
    calculateOrderTotal();
}

function calculateOrderTotal() {
    const item = getSelectedOrderItem();
    const qty = parseInt(document.getElementById('order-qty').value) || 0;
    const orderType = document.querySelector('input[name="orderType"]:checked')?.value || '구매';

    if (!item) {
        document.getElementById('order-total-display').textContent = '0 원';
        document.getElementById('order-set-calc').textContent = '0세트';
        return;
    }

    const bSize = Number(item.bundle_size) || 100;
    document.getElementById('order-bundle-info').textContent = `1세트(칸) = ${bSize.toLocaleString()}개`;
    document.getElementById('order-set-calc').textContent = formatBundleText(qty, bSize);

    const unitPrice = orderType === '구매' ? item.sell_price : item.buy_price;
    const total = unitPrice * qty;
    document.getElementById('order-total-display').textContent = `${total.toLocaleString()} 원`;
}

async function submitOrder(e) {
    e.preventDefault();
    const item = getSelectedOrderItem();
    if (!item) return alert('품목을 먼저 선택해 주세요.');

    const orderType = document.querySelector('input[name="orderType"]:checked').value;
    const quantity = parseInt(document.getElementById('order-qty').value) || 1;
    const unitPrice = orderType === '구매' ? item.sell_price : item.buy_price;
    const totalPrice = unitPrice * quantity;
    const customerName = document.getElementById('order-customer').value.trim();
    const customerContact = document.getElementById('order-contact').value.trim();
    const isAnonymous = document.getElementById('order-anonymous').checked;
    const bundleSize = Number(item.bundle_size) || 100;

    const { error } = await db.rpc('jb_submit_order_with_webhook', {
        p_order_type: orderType,
        p_item_name: item.name,
        p_quantity: quantity,
        p_unit_price: unitPrice,
        p_total_price: totalPrice,
        p_customer_name: customerName,
        p_customer_contact: customerContact,
        p_is_anonymous: isAnonymous,
        p_bundle_size: bundleSize
    });

    if (error) return alert('접수 중 오류가 발생했습니다: ' + error.message);

    alert(`✅ J&B 홀딩스에 [${orderType}] 예약이 접수되었습니다!${isAnonymous ? '\n(홈페이지 현황판에는 익명으로 보호 표시됩니다.)' : ''}`);
    document.getElementById('order-form').reset();
    calculateOrderTotal();
    await fetchAllData(true);
}

// =========================================================
// 3. 직원(담당자) 개인 PIN 로그인 & 업무 터미널
// =========================================================
function restoreStaffSession() {
    const saved = localStorage.getItem('jb_staff_session');
    if (saved) {
        try {
            loggedInStaff = JSON.parse(saved);
            updateHeaderStaffButton();
        } catch (e) {
            localStorage.removeItem('jb_staff_session');
        }
    }
}

function updateHeaderStaffButton() {
    const btn = document.getElementById('header-staff-btn');
    if (!btn) return;
    if (loggedInStaff) {
        btn.textContent = `👷 ${loggedInStaff.name}님 업무창`;
        btn.className = 'text-xs bg-amber-400 hover:bg-amber-500 text-slate-900 font-extrabold px-3 py-2 rounded-lg shadow transition';
    } else {
        btn.textContent = '👷 직원 근무/업무';
        btn.className = 'text-xs bg-emerald-700 hover:bg-emerald-600 text-white font-bold px-3 py-2 rounded-lg border border-emerald-600 transition';
    }
}

async function openStaffAuth() {
    if (loggedInStaff) {
        await fetchAllData(true);
        document.getElementById('staff-work-modal').classList.remove('hidden');
        document.getElementById('staff-work-modal').classList.add('flex');
        return;
    }

    const select = document.getElementById('staff-login-select');
    if (staffData.length === 0) {
        alert('현재 등록된 직원이 없습니다. 관리자에게 직원 등록을 요청해 주세요.');
        return;
    }

    select.innerHTML = staffData.map(st => `<option value="${st.id}">${st.name} (${st.role} · ${st.department})</option>`).join('');
    document.getElementById('staff-login-pin').value = '';
    document.getElementById('staff-auth-modal').classList.remove('hidden');
    document.getElementById('staff-auth-modal').classList.add('flex');
    document.getElementById('staff-login-pin').focus();
}

async function verifyStaffLogin() {
    const staffId = Number(document.getElementById('staff-login-select').value);
    const pin = document.getElementById('staff-login-pin').value.trim();
    if (!pin) return alert('개인 PIN 번호를 입력해 주세요.');

    const { data, error } = await db.rpc('jb_staff_login', {
        p_staff_id: staffId,
        p_pin: pin
    });

    if (error) {
        alert('❌ ' + error.message);
        return;
    }

    if (data && data.length > 0) {
        loggedInStaff = { ...data[0], pin };
        localStorage.setItem('jb_staff_session', JSON.stringify(loggedInStaff));
        updateHeaderStaffButton();
        await fetchAllData(true);
        closeModal('staff-auth-modal');
        document.getElementById('staff-work-modal').classList.remove('hidden');
        document.getElementById('staff-work-modal').classList.add('flex');
    }
}

function logoutStaff() {
    loggedInStaff = null;
    localStorage.removeItem('jb_staff_session');
    updateHeaderStaffButton();
    closeModal('staff-work-modal');
    alert('로그아웃 되었습니다.');
}

async function toggleMyWorkStatus(nextOnline) {
    if (!loggedInStaff) return;

    const { error } = await db.rpc('jb_staff_toggle_status', {
        p_staff_id: loggedInStaff.id,
        p_pin: loggedInStaff.pin,
        p_is_online: nextOnline
    });

    if (error) return alert('상태 변경 실패: ' + error.message);

    loggedInStaff.is_online = nextOnline;
    localStorage.setItem('jb_staff_session', JSON.stringify(loggedInStaff));
    await fetchAllData(true);
    alert(nextOnline ? '● 출근 처리되었습니다! (영업중)' : '○ 퇴근 처리되었습니다.');
}

function renderStaffWorkDashboard() {
    if (!loggedInStaff) return;

    document.getElementById('staff-work-title').textContent = `${loggedInStaff.name} (${loggedInStaff.role}) 업무 터미널`;
    document.getElementById('staff-work-subtitle').textContent = `소속: ${loggedInStaff.department} · 담당 품목 권한: ${loggedInStaff.assigned_item || '전체'}`;

    const statusEl = document.getElementById('staff-current-status-text');
    if (loggedInStaff.is_online) {
        statusEl.textContent = '● 현재 근무중 (홈페이지에 출근 표시됨)';
        statusEl.className = 'text-lg font-extrabold mt-0.5 text-emerald-600';
    } else {
        statusEl.textContent = '○ 현재 퇴근 상태';
        statusEl.className = 'text-lg font-extrabold mt-0.5 text-slate-500';
    }

    const itemsBody = document.getElementById('staff-items-body');
    const assigned = loggedInStaff.assigned_item || '전체';
    const myItems = assigned === '전체'
        ? itemsData
        : itemsData.filter(i => i.name === assigned);

    if (myItems.length === 0) {
        itemsBody.innerHTML = `<tr><td colspan="5" class="p-4 text-center text-slate-400">배정된 담당 품목이 없습니다.</td></tr>`;
    } else {
        itemsBody.innerHTML = myItems.map(item => {
            const bSize = Number(item.bundle_size) || 100;
            return `
                <tr>
                    <td class="p-3 font-bold text-slate-500">${item.category}</td>
                    <td class="p-3">
                        <div class="font-extrabold text-slate-900">${item.name}</div>
                        <div class="text-[11px] text-slate-500">현재: ${formatBundleText(item.stock, bSize)}</div>
                    </td>
                    <td class="p-3 text-right text-slate-600">판매가 ${item.buy_price.toLocaleString()}원 / 구매가 ${item.sell_price.toLocaleString()}원</td>
                    <td class="p-3 text-right">
                        <input type="number" id="staff-stock-input-${item.id}" value="${item.stock}" min="0" class="border border-slate-300 rounded-lg px-2.5 py-1 w-24 text-right font-extrabold text-slate-900">
                    </td>
                    <td class="p-3 text-center">
                        <button onclick="staffUpdateItemStock(${item.id})" class="bg-emerald-700 hover:bg-emerald-800 text-white font-bold px-3 py-1 rounded-lg">재고 저장</button>
                    </td>
                </tr>
            `;
        }).join('');
    }

    const ordersBody = document.getElementById('staff-orders-body');
    if (ordersData.length === 0) {
        ordersBody.innerHTML = `<tr><td colspan="6" class="p-4 text-center text-slate-400">접수된 주문 내역이 없습니다.</td></tr>`;
    } else {
        ordersBody.innerHTML = ordersData.map(ord => {
            const item = itemsData.find(i => i.name === ord.item_name);
            const bSize = item ? (Number(item.bundle_size) || 100) : 100;
            const statusBadge = ord.status === '완료'
                ? 'bg-emerald-100 text-emerald-800'
                : ord.status === '취소'
                ? 'bg-rose-100 text-rose-700'
                : 'bg-amber-100 text-amber-800';
            return `
                <tr>
                    <td class="p-3 font-bold ${ord.order_type === '구매' ? 'text-blue-700' : 'text-emerald-700'}">${ord.order_type}</td>
                    <td class="p-3">
                        <div class="font-bold text-slate-900">${ord.item_name}</div>
                        <div class="text-[11px] text-slate-500">${formatBundleText(ord.quantity, bSize)}</div>
                    </td>
                    <td class="p-3 text-right font-extrabold">${ord.total_price.toLocaleString()}원</td>
                    <td class="p-3">
                        <div class="font-bold">${ord.customer_name} ${ord.is_anonymous ? '<span class="text-[10px] bg-slate-200 text-slate-700 px-1 rounded">익명신청</span>' : ''}</div>
                        <div class="text-[11px] text-slate-500">${ord.customer_contact}</div>
                    </td>
                    <td class="p-3 text-center">
                        <span class="px-2 py-0.5 rounded-full font-bold text-[11px] ${statusBadge}">${ord.status}</span>
                        ${ord.processed_by ? `<div class="text-[10px] text-slate-500 mt-0.5">담당: ${ord.processed_by}</div>` : ''}
                    </td>
                    <td class="p-3 text-center space-x-1 whitespace-nowrap">
                        <button onclick="staffProcessOrder(${ord.id}, '완료')" class="bg-emerald-600 hover:bg-emerald-700 text-white px-2.5 py-1 rounded font-bold">완료 처리</button>
                        <button onclick="staffProcessOrder(${ord.id}, '취소')" class="bg-slate-400 hover:bg-slate-500 text-white px-2.5 py-1 rounded font-bold">취소</button>
                    </td>
                </tr>
            `;
        }).join('');
    }
}

async function staffUpdateItemStock(itemId) {
    if (!loggedInStaff) return;
    const newStock = Number(document.getElementById(`staff-stock-input-${itemId}`).value) || 0;

    const { error } = await db.rpc('jb_staff_update_stock', {
        p_staff_id: loggedInStaff.id,
        p_pin: loggedInStaff.pin,
        p_item_id: itemId,
        p_new_stock: newStock
    });

    if (error) return alert('❌ ' + error.message);

    if (document.activeElement) document.activeElement.blur();
    pendingRealtimeSync = false;
    await fetchAllData(true);
    alert('✅ 재고 수량이 반영되었습니다.');
}

async function staffProcessOrder(orderId, nextStatus) {
    if (!loggedInStaff) return;
    if (!confirm(`해당 주문을 [${nextStatus}] 상태로 처리하시겠습니까?\n(완료 시 보유 재고가 자동으로 증감됩니다.)`)) return;

    const { error } = await db.rpc('jb_staff_process_order', {
        p_staff_id: loggedInStaff.id,
        p_pin: loggedInStaff.pin,
        p_order_id: orderId,
        p_status: nextStatus
    });

    if (error) return alert('❌ ' + error.message);

    if (document.activeElement) document.activeElement.blur();
    pendingRealtimeSync = false;
    await fetchAllData(true);
    alert(`✅ [${nextStatus}] 처리 및 재고 반영이 완료되었습니다. (처리자: ${loggedInStaff.name})`);
}

// =========================================================
// 4. 관리자 인증 및 웹훅 설정
// =========================================================
function openAdminAuth() {
    document.getElementById('admin-pw-input').value = '';
    document.getElementById('admin-auth-modal').classList.remove('hidden');
    document.getElementById('admin-auth-modal').classList.add('flex');
    document.getElementById('admin-pw-input').focus();
}

function closeModal(id) {
    document.getElementById(id).classList.add('hidden');
    document.getElementById(id).classList.remove('flex');
}

async function verifyAdmin() {
    const inputPw = document.getElementById('admin-pw-input').value.trim();
    if (!inputPw) return alert('비밀번호를 입력해 주세요.');

    const { data, error } = await db.rpc('jb_admin_get_settings', { p_password: inputPw });

    if (error) {
        alert('❌ ' + error.message);
        return;
    }

    currentAdminPw = inputPw;
    webhookUrls = { buy: '', sell: '' };

    if (data) {
        data.forEach(row => {
            if (row.key === 'discord_webhook_buy') webhookUrls.buy = row.value;
            if (row.key === 'discord_webhook_sell') webhookUrls.sell = row.value;
        });
    }

    await fetchAllData(true);
    updateWebhookUI();
    closeModal('admin-auth-modal');
    document.getElementById('admin-dashboard-modal').classList.remove('hidden');
    document.getElementById('admin-dashboard-modal').classList.add('flex');
}

function updateWebhookUI() {
    const buyInput = document.getElementById('setting-webhook-buy');
    const sellInput = document.getElementById('setting-webhook-sell');
    const buyBadge = document.getElementById('badge-webhook-buy');
    const sellBadge = document.getElementById('badge-webhook-sell');

    buyInput.value = webhookUrls.buy;
    sellInput.value = webhookUrls.sell;

    if (webhookUrls.buy) {
        buyBadge.textContent = '● 연동됨';
        buyBadge.className = 'text-xs font-bold px-2.5 py-0.5 rounded-full bg-emerald-100 text-emerald-800 border border-emerald-300';
    } else {
        buyBadge.textContent = '○ 미연동';
        buyBadge.className = 'text-xs font-bold px-2.5 py-0.5 rounded-full bg-slate-200 text-slate-600';
    }

    if (webhookUrls.sell) {
        sellBadge.textContent = '● 연동됨';
        sellBadge.className = 'text-xs font-bold px-2.5 py-0.5 rounded-full bg-blue-100 text-blue-800 border border-blue-300';
    } else {
        sellBadge.textContent = '○ 미연동';
        sellBadge.className = 'text-xs font-bold px-2.5 py-0.5 rounded-full bg-slate-200 text-slate-600';
    }
}

async function saveWebhook(type) {
    const inputId = type === 'buy' ? 'setting-webhook-buy' : 'setting-webhook-sell';
    const dbKey = type === 'buy' ? 'discord_webhook_buy' : 'discord_webhook_sell';
    const label = type === 'buy' ? '[판매하기] 전용' : '[구매하기] 전용';
    const url = document.getElementById(inputId).value.trim();

    const { error } = await db.rpc('jb_admin_update_setting', {
        p_password: currentAdminPw,
        p_key: dbKey,
        p_value: url
    });

    if (error) return alert('저장 실패: ' + error.message);

    webhookUrls[type] = url;
    updateWebhookUI();
    alert(`✅ ${label} 디스코드 웹훅 URL이 저장되었습니다.`);
}

async function clearWebhook(type) {
    const label = type === 'buy' ? '[판매하기] 전용' : '[구매하기] 전용';
    if (!confirm(`${label} 디스코드 웹훅 연동을 해제(삭제)하시겠습니까?`)) return;

    const dbKey = type === 'buy' ? 'discord_webhook_buy' : 'discord_webhook_sell';
    const { error } = await db.rpc('jb_admin_update_setting', {
        p_password: currentAdminPw,
        p_key: dbKey,
        p_value: ''
    });

    if (error) return alert('해제 실패: ' + error.message);

    webhookUrls[type] = '';
    updateWebhookUI();
    alert(`${label} 웹훅 연동이 해제되었습니다.`);
}

async function testWebhook(type) {
    const url = document.getElementById(type === 'buy' ? 'setting-webhook-buy' : 'setting-webhook-sell').value.trim();
    if (!url) return alert('먼저 웹훅 URL을 입력해 주세요.');

    const isBuy = type === 'buy';
    const payload = {
        username: "J&B 홀딩스 접수알리미",
        embeds: [{
            title: isBuy ? "💰 [테스트] 판매하기 채널 웹훅 연동 성공!" : "🛒 [테스트] 구매하기 채널 웹훅 연동 성공!",
            description: isBuy
                ? "앞으로 손님이 자원을 [판매하기]로 신청하면 이 채널로 알림이 도착합니다."
                : "앞으로 손님이 물품을 [구매하기]로 신청하면 이 채널로 알림이 도착합니다.",
            color: isBuy ? 3066993 : 3447003,
            footer: { text: "J&B 홀딩스 (줍고 베는 종합상회)" },
            timestamp: new Date().toISOString()
        }]
    };

    try {
        const res = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        });
        if (res.ok) alert('🔔 디스코드 채널로 테스트 알림이 발송되었습니다! 디스코드를 확인해 주세요.');
        else alert('발송에 실패했습니다. 웹훅 URL이 올바른지 확인해 주세요.');
    } catch (err) {
        alert('네트워크 오류가 발생했습니다: ' + err.message);
    }
}

async function saveAdminPassword() {
    const newPw = document.getElementById('setting-admin-pw').value.trim();
    if (!newPw) return alert('새 비밀번호를 입력해 주세요.');

    const { error } = await db.rpc('jb_admin_update_setting', {
        p_password: currentAdminPw,
        p_key: 'admin_password',
        p_value: newPw
    });

    if (error) return alert('변경 실패: ' + error.message);

    currentAdminPw = newPw;
    document.getElementById('setting-admin-pw').value = '';
    alert('✅ 관리자 비밀번호가 변경되었습니다.');
}

function switchAdminTab(tabName) {
    document.querySelectorAll('.admin-tab-content').forEach(el => el.classList.add('hidden'));
    document.getElementById(`admin-tab-${tabName}`).classList.remove('hidden');

    document.querySelectorAll('.admin-tab-btn').forEach(btn => {
        btn.className = 'admin-tab-btn text-slate-600 hover:text-slate-900 px-4 py-2.5 rounded-t-xl';
    });
    document.getElementById(`tab-btn-${tabName}`).className = 'admin-tab-btn bg-white text-slate-900 px-4 py-2.5 rounded-t-xl border-t border-x border-slate-200';
}

// =========================================================
// 5. 관리자 CRUD (품목 1세트 개수 포함 · 담당자 · 장부 + 재고 자동연동)
// =========================================================
function toggleAllCheckboxes(masterCheckbox, className) {
    document.querySelectorAll(`.${className}`).forEach(cb => {
        cb.checked = masterCheckbox.checked;
    });
}

async function deleteSelected(tableName, checkboxClass) {
    const checkedIds = Array.from(document.querySelectorAll(`.${checkboxClass}:checked`)).map(cb => Number(cb.value));
    if (checkedIds.length === 0) return alert('삭제할 항목을 먼저 체크해 주세요.');
    if (!confirm(`선택한 ${checkedIds.length}개 항목을 정말 삭제하시겠습니까?`)) return;

    const { error } = await db.from(tableName).delete().in('id', checkedIds);
    if (error) alert('부분 삭제 실패: ' + error.message);
    else await fetchAllData(true);
}

async function deleteAll(tableName, label) {
    if (!confirm(`⚠️ 경고: [${label}] 데이터를 모두 일괄 삭제하시겠습니까?\n삭제 후에는 복구할 수 없습니다.`)) return;

    const { error } = await db.from(tableName).delete().neq('id', 0);
    if (error) alert('일괄 삭제 실패: ' + error.message);
    else await fetchAllData(true);
}

async function deleteSingle(tableName, id) {
    if (!confirm('해당 항목을 삭제하시겠습니까?')) return;
    await db.from(tableName).delete().eq('id', id);
    await fetchAllData(true);
}

// --- (A) 품목 관리 ---
function renderAdminItems() {
    const tbody = document.getElementById('admin-items-body');
    tbody.innerHTML = itemsData.map(item => `
        <tr class="hover:bg-slate-50">
            <td class="p-3"><input type="checkbox" class="item-chk" value="${item.id}"></td>
            <td class="p-3">
                <select id="edit-cat-${item.id}" class="border rounded px-2 py-1 bg-white">
                    <option value="원자재" ${item.category === '원자재' ? 'selected' : ''}>원자재</option>
                    <option value="제련/주괴" ${item.category === '제련/주괴' ? 'selected' : ''}>제련/주괴</option>
                    <option value="부품/제작" ${item.category === '부품/제작' ? 'selected' : ''}>부품/제작</option>
                </select>
            </td>
            <td class="p-3"><input type="text" id="edit-name-${item.id}" value="${item.name}" class="border rounded px-2 py-1 w-32 font-bold"></td>
            <td class="p-3"><input type="number" id="edit-buy-${item.id}" value="${item.buy_price}" class="border rounded px-2 py-1 w-24 text-right"></td>
            <td class="p-3"><input type="number" id="edit-sell-${item.id}" value="${item.sell_price}" class="border rounded px-2 py-1 w-24 text-right"></td>
            <td class="p-3"><input type="number" id="edit-bundle-${item.id}" value="${item.bundle_size || 100}" min="1" class="border rounded px-2 py-1 w-20 text-right font-bold text-amber-800"></td>
            <td class="p-3"><input type="number" id="edit-stock-${item.id}" value="${item.stock}" class="border rounded px-2 py-1 w-20 text-right"></td>
            <td class="p-3">
                <select id="edit-status-${item.id}" class="border rounded px-2 py-1 bg-white">
                    <option value="거래가능" ${item.status === '거래가능' ? 'selected' : ''}>거래가능</option>
                    <option value="재고부족" ${item.status === '재고부족' ? 'selected' : ''}>재고부족</option>
                    <option value="준비중" ${item.status === '준비중' ? 'selected' : ''}>준비중</option>
                </select>
            </td>
            <td class="p-3 text-center space-x-1 whitespace-nowrap">
                <button onclick="updateItem(${item.id})" class="bg-blue-600 text-white px-2.5 py-1 rounded font-bold">수정</button>
                <button onclick="deleteSingle('jb_items', ${item.id})" class="bg-rose-600 text-white px-2.5 py-1 rounded font-bold">삭제</button>
            </td>
        </tr>
    `).join('');
}

async function addItem(e) {
    e.preventDefault();
    const category = document.getElementById('new-item-cat').value;
    const name = document.getElementById('new-item-name').value.trim();
    const buy_price = Number(document.getElementById('new-item-buy').value) || 0;
    const sell_price = Number(document.getElementById('new-item-sell').value) || 0;
    const bundle_size = Math.max(1, Number(document.getElementById('new-item-bundle').value) || 100);
    const stock = Number(document.getElementById('new-item-stock').value) || 0;

    await db.from('jb_items').insert([{ category, name, buy_price, sell_price, bundle_size, stock, status: '거래가능' }]);
    e.target.reset();
    document.getElementById('new-item-buy').value = 0;
    document.getElementById('new-item-sell').value = 0;
    document.getElementById('new-item-bundle').value = 100;
    document.getElementById('new-item-stock').value = 0;
    if (document.activeElement) document.activeElement.blur();
    pendingRealtimeSync = false;
    await fetchAllData(true);
}

async function updateItem(id) {
    const category = document.getElementById(`edit-cat-${id}`).value;
    const name = document.getElementById(`edit-name-${id}`).value.trim();
    const buy_price = Number(document.getElementById(`edit-buy-${id}`).value) || 0;
    const sell_price = Number(document.getElementById(`edit-sell-${id}`).value) || 0;
    const bundle_size = Math.max(1, Number(document.getElementById(`edit-bundle-${id}`).value) || 100);
    const stock = Number(document.getElementById(`edit-stock-${id}`).value) || 0;
    const status = document.getElementById(`edit-status-${id}`).value;

    await db.from('jb_items').update({ category, name, buy_price, sell_price, bundle_size, stock, status }).eq('id', id);
    if (document.activeElement) document.activeElement.blur();
    pendingRealtimeSync = false;
    await fetchAllData(true);
    alert('✅ 품목 정보가 수정되었습니다.');
}

// --- (B) 담당자 명단·PIN 관리 ---
function renderAdminStaffItemOptions() {
    const select = document.getElementById('new-staff-item');
    if (!select) return;
    const prev = select.value;
    select.innerHTML = `<option value="전체">전체 품목</option>` + itemsData.map(i => `<option value="${i.name}">${i.name}</option>`).join('');
    if (prev) select.value = prev;
}

function renderAdminStaff() {
    const tbody = document.getElementById('admin-staff-body');
    const itemOptionsHtml = (selectedVal) => {
        const opts = ['전체', ...itemsData.map(i => i.name)];
        return opts.map(opt => `<option value="${opt}" ${selectedVal === opt ? 'selected' : ''}>${opt}</option>`).join('');
    };

    tbody.innerHTML = staffData.map(st => `
        <tr class="hover:bg-slate-50">
            <td class="p-3"><input type="checkbox" class="staff-chk" value="${st.id}"></td>
            <td class="p-3">
                <button onclick="toggleStaffOnline(${st.id}, ${!st.is_online})" class="px-2.5 py-1 rounded-full font-bold whitespace-nowrap ${st.is_online ? 'bg-emerald-100 text-emerald-700' : 'bg-slate-200 text-slate-600'}">
                    ${st.is_online ? '● 근무중' : '○ 퇴근'}
                </button>
            </td>
            <td class="p-3"><input type="text" id="st-name-${st.id}" value="${st.name}" class="border rounded px-2 py-1 w-20 font-bold"></td>
            <td class="p-3"><input type="text" id="st-role-${st.id}" value="${st.role}" class="border rounded px-2 py-1 w-24"></td>
            <td class="p-3"><input type="text" id="st-dept-${st.id}" value="${st.department}" class="border rounded px-2 py-1 w-28"></td>
            <td class="p-3"><input type="text" id="st-phone-${st.id}" value="${st.phone}" class="border rounded px-2 py-1 w-24"></td>
            <td class="p-3">
                <select id="st-item-${st.id}" class="border rounded px-1.5 py-1 bg-white">
                    ${itemOptionsHtml(st.assigned_item || '전체')}
                </select>
            </td>
            <td class="p-3"><input type="text" id="st-pin-${st.id}" value="${st.pin_code || '1111'}" class="border rounded px-2 py-1 w-16 text-center font-mono"></td>
            <td class="p-3 text-center space-x-1 whitespace-nowrap">
                <button onclick="updateStaff(${st.id})" class="bg-blue-600 text-white px-2.5 py-1 rounded font-bold">수정</button>
                <button onclick="deleteSingle('jb_staff', ${st.id})" class="bg-rose-600 text-white px-2.5 py-1 rounded font-bold">삭제</button>
            </td>
        </tr>
    `).join('');
}

async function addStaff(e) {
    e.preventDefault();
    const name = document.getElementById('new-staff-name').value.trim();
    const role = document.getElementById('new-staff-role').value.trim();
    const department = document.getElementById('new-staff-dept').value;
    const phone = document.getElementById('new-staff-phone').value.trim();
    const assigned_item = document.getElementById('new-staff-item').value;
    const pin_code = document.getElementById('new-staff-pin').value.trim() || '1111';

    await db.from('jb_staff').insert([{ name, role, department, phone, assigned_item, pin_code, is_online: true }]);
    e.target.reset();
    document.getElementById('new-staff-pin').value = '1111';
    if (document.activeElement) document.activeElement.blur();
    pendingRealtimeSync = false;
    await fetchAllData(true);
}

async function toggleStaffOnline(id, nextState) {
    await db.from('jb_staff').update({ is_online: nextState }).eq('id', id);
    await fetchAllData(true);
}

async function updateStaff(id) {
    const name = document.getElementById(`st-name-${id}`).value.trim();
    const role = document.getElementById(`st-role-${id}`).value.trim();
    const department = document.getElementById(`st-dept-${id}`).value.trim();
    const phone = document.getElementById(`st-phone-${id}`).value.trim();
    const assigned_item = document.getElementById(`st-item-${id}`).value;
    const pin_code = document.getElementById(`st-pin-${id}`).value.trim() || '1111';

    await db.from('jb_staff').update({ name, role, department, phone, assigned_item, pin_code }).eq('id', id);
    if (document.activeElement) document.activeElement.blur();
    pendingRealtimeSync = false;
    await fetchAllData(true);
    alert('✅ 담당자 정보 및 PIN 권한이 수정되었습니다.');
}

// --- (C) 구매/판매 정산 장부 관리 (재고 자동 증감 연동) ---
function renderAdminOrders() {
    const tbody = document.getElementById('admin-orders-body');
    let sellTotal = 0;
    let buyTotal = 0;

    tbody.innerHTML = ordersData.map(ord => {
        if (ord.status === '완료') {
            if (ord.order_type === '구매') sellTotal += ord.total_price;
            else buyTotal += ord.total_price;
        }

        const item = itemsData.find(i => i.name === ord.item_name);
        const bSize = item ? (Number(item.bundle_size) || 100) : 100;

        return `
            <tr class="hover:bg-slate-50">
                <td class="p-3"><input type="checkbox" class="order-chk" value="${ord.id}"></td>
                <td class="p-3 font-bold ${ord.order_type === '구매' ? 'text-blue-700' : 'text-emerald-700'}">${ord.order_type}</td>
                <td class="p-3">
                    <div class="font-bold">${ord.item_name}</div>
                    <div class="text-[11px] text-slate-500">${formatBundleText(ord.quantity, bSize)}</div>
                </td>
                <td class="p-3"><input type="number" id="ord-qty-${ord.id}" value="${ord.quantity}" class="border rounded px-2 py-1 w-16 text-right"></td>
                <td class="p-3"><input type="number" id="ord-total-${ord.id}" value="${ord.total_price}" class="border rounded px-2 py-1 w-24 text-right font-bold"></td>
                <td class="p-3">
                    <div class="font-bold">${ord.customer_name} ${ord.is_anonymous ? '<span class="text-[10px] bg-slate-200 text-slate-700 px-1 rounded">익명</span>' : ''}</div>
                    <div class="text-[11px] text-slate-500">${ord.customer_contact}</div>
                </td>
                <td class="p-3">
                    <select id="ord-status-${ord.id}" class="border rounded px-2 py-1 bg-white font-bold">
                        <option value="대기중" ${ord.status === '대기중' ? 'selected' : ''}>대기중</option>
                        <option value="완료" ${ord.status === '완료' ? 'selected' : ''}>완료</option>
                        <option value="취소" ${ord.status === '취소' ? 'selected' : ''}>취소</option>
                    </select>
                    ${ord.processed_by ? `<div class="text-[10px] text-emerald-700 font-bold mt-0.5">처리: ${ord.processed_by}</div>` : ''}
                </td>
                <td class="p-3 text-center space-x-1 whitespace-nowrap">
                    <button onclick="updateOrder(${ord.id})" class="bg-blue-600 text-white px-2.5 py-1 rounded font-bold">수정</button>
                    <button onclick="deleteSingle('jb_orders', ${ord.id})" class="bg-rose-600 text-white px-2.5 py-1 rounded font-bold">삭제</button>
                </td>
            </tr>
        `;
    }).join('');

    document.getElementById('stat-sell-total').textContent = `${sellTotal.toLocaleString()} 원`;
    document.getElementById('stat-buy-total').textContent = `${buyTotal.toLocaleString()} 원`;
    document.getElementById('stat-net-total').textContent = `${(sellTotal - buyTotal).toLocaleString()} 원`;
}

async function updateOrder(id) {
    const quantity = Number(document.getElementById(`ord-qty-${id}`).value) || 0;
    const total_price = Number(document.getElementById(`ord-total-${id}`).value) || 0;
    const status = document.getElementById(`ord-status-${id}`).value;

    const { error } = await db.rpc('jb_admin_update_order', {
        p_password: currentAdminPw,
        p_order_id: id,
        p_quantity: quantity,
        p_total_price: total_price,
        p_status: status
    });

    if (error) return alert('❌ 수정 실패: ' + error.message);

    if (document.activeElement) document.activeElement.blur();
    pendingRealtimeSync = false;
    await fetchAllData(true);
    alert('✅ 주문/정산 내역 및 보유 재고가 반영되었습니다.');
}
