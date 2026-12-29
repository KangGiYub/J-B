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
// =========================================================
// [v6 확장 모듈 1/3] 데이터 동기화 + 구매 리미트 + 시세판·현황판
// =========================================================
let staffStocksData = [];
let internalTradesData = [];
let cartItems = [];

const _origFetchAllData = fetchAllData;
fetchAllData = async function(forceRender = false) {
    const [stocksRes, intRes] = await Promise.all([
        db.from('jb_staff_stocks').select('*'),
        db.from('jb_internal_trades').select('*').order('id', { ascending: false })
    ]);
    if (stocksRes.data) staffStocksData = stocksRes.data;
    if (intRes.data) internalTradesData = intRes.data;
    await _origFetchAllData(forceRender);
    if (typeof renderAdminInternalTrades === 'function') renderAdminInternalTrades();
};

db.channel('jb-holdings-v6-ext')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'jb_staff_stocks' }, () => handleRealtimeEvent())
    .on('postgres_changes', { event: '*', schema: 'public', table: 'jb_internal_trades' }, () => handleRealtimeEvent())
    .subscribe();

function getItemPurchaseLimit(itemId) {
    const stocks = staffStocksData.filter(s => Number(s.item_id) === Number(itemId) && Number(s.quantity) > 0);
    if (stocks.length === 0) {
        const item = itemsData.find(i => Number(i.id) === Number(itemId));
        return item ? Number(item.stock) || 0 : 0;
    }
    return Math.max(...stocks.map(s => Number(s.quantity) || 0));
}

function getStaffStockBreakdown(itemId) {
    const stocks = staffStocksData.filter(s => Number(s.item_id) === Number(itemId) && Number(s.quantity) > 0);
    if (stocks.length === 0) return '개별 배정 재고 없음';
    return stocks.map(s => {
        const st = staffData.find(x => Number(x.id) === Number(s.staff_id));
        return `${st ? st.name : '담당자'}: ${Number(s.quantity).toLocaleString()}개`;
    }).join(' · ');
}

renderPublicItems = function() {
    const buyBody = document.getElementById('public-buy-items-body');
    const sellBody = document.getElementById('public-sell-items-body');
    const filtered = currentCategory === '전체' ? itemsData : itemsData.filter(i => i.category === currentCategory);
    if (filtered.length === 0) {
        buyBody.innerHTML = `<tr><td colspan="5" class="py-6 text-center text-slate-400 text-xs">등록된 품목이 없습니다.</td></tr>`;
        sellBody.innerHTML = `<tr><td colspan="5" class="py-6 text-center text-slate-400 text-xs">등록된 품목이 없습니다.</td></tr>`;
        return;
    }
    buyBody.innerHTML = filtered.map(item => {
        const bSize = Number(item.bundle_size) || 100;
        const badge = item.status === '준비중' ? 'bg-slate-100 text-slate-600 border-slate-200' : 'bg-emerald-50 text-emerald-700 border-emerald-200';
        return `<tr onclick="selectOrderItemAndType(${item.id}, '판매')" class="hover:bg-emerald-50/50 cursor-pointer transition">
            <td class="py-3 px-4 text-xs font-bold text-slate-500">${item.category}</td>
            <td class="py-3 px-4 font-extrabold text-slate-900">${item.name}</td>
            <td class="py-3 px-4 text-center text-xs text-slate-600 font-semibold">${bSize.toLocaleString()}개 / 1세트</td>
            <td class="py-3 px-4 text-right font-extrabold text-emerald-700">${item.buy_price.toLocaleString()}원</td>
            <td class="py-3 px-4 text-center"><span class="text-[11px] font-bold px-2 py-0.5 rounded-full border ${badge}">${item.status === '준비중' ? '준비중' : '판매가능'}</span></td>
        </tr>`;
    }).join('');
    sellBody.innerHTML = filtered.map(item => {
        const maxLimit = getItemPurchaseLimit(item.id);
        const breakdown = getStaffStockBreakdown(item.id);
        const badge = item.status === '거래가능' ? 'bg-blue-50 text-blue-700 border-blue-200' : item.status === '재고부족' ? 'bg-amber-50 text-amber-700 border-amber-200' : 'bg-slate-100 text-slate-600 border-slate-200';
        return `<tr onclick="selectOrderItemAndType(${item.id}, '구매')" class="hover:bg-blue-50/50 cursor-pointer transition">
            <td class="py-3 px-4 text-xs font-bold text-slate-500">${item.category}</td>
            <td class="py-3 px-4 font-extrabold text-slate-900">${item.name}</td>
            <td class="py-3 px-4 text-right font-extrabold text-blue-700">${item.sell_price.toLocaleString()}원</td>
            <td class="py-3 px-4 text-right">
                <div class="font-extrabold text-slate-900">총 ${item.stock.toLocaleString()}개 <span class="text-[11px] text-blue-700 font-bold">(최대 ${maxLimit.toLocaleString()}개)</span></div>
                <div class="text-[11px] text-slate-500">${breakdown}</div>
            </td>
            <td class="py-3 px-4 text-center"><span class="text-[11px] font-bold px-2 py-0.5 rounded-full border ${badge}">${item.status}</span></td>
        </tr>`;
    }).join('');
};

renderPublicOrders = function() {
    const tbody = document.getElementById('public-orders-body');
    if (!tbody) return;
    if (publicOrdersData.length === 0) {
        tbody.innerHTML = `<tr><td colspan="5" class="py-6 text-center text-slate-400">현재 대기·진행 중인 거래가 없습니다.</td></tr>`;
        return;
    }
    tbody.innerHTML = publicOrdersData.map(ord => {
        const item = itemsData.find(i => i.name === ord.item_name);
        const bSize = item ? (Number(item.bundle_size) || 100) : 100;
        const badge = ord.status === '진행중' ? 'bg-blue-100 text-blue-800 border border-blue-200' : 'bg-amber-100 text-amber-800';
        return `<tr>
            <td class="py-3 px-4 font-bold ${ord.order_type === '구매' ? 'text-blue-700' : 'text-emerald-700'}">${ord.order_type}</td>
            <td class="py-3 px-4 font-bold text-slate-800">${ord.display_name}</td>
            <td class="py-3 px-4"><span class="font-bold text-slate-900">${ord.item_name}</span> <span class="text-slate-500 ml-1">(${formatBundleText(ord.quantity, bSize)})</span></td>
            <td class="py-3 px-4 text-right font-extrabold text-slate-900">${ord.total_price.toLocaleString()}원</td>
            <td class="py-3 px-4 text-center">
                <span class="px-2 py-0.5 rounded-full font-bold text-[11px] ${badge}">${ord.status}</span>
                ${ord.processed_by ? `<div class="text-[11px] font-bold text-blue-700 mt-0.5">담당: ${ord.processed_by}</div>` : ''}
            </td>
        </tr>`;
    }).join('');
};
// =========================================================
// [v6 확장 모듈 2/3] 구매 리미트 자동 제어 + 장바구니 담기/일괄 접수
// =========================================================
calculateOrderTotal = function() {
    const item = getSelectedOrderItem();
    const qtyInput = document.getElementById('order-qty');
    let qty = parseInt(qtyInput.value) || 0;
    const orderType = document.querySelector('input[name="orderType"]:checked')?.value || '구매';
    const limitBadge = document.getElementById('order-limit-badge');

    if (!item) {
        document.getElementById('order-total-display').textContent = '0 원';
        document.getElementById('order-set-calc').textContent = '0세트';
        return;
    }

    const maxLimit = getItemPurchaseLimit(item.id);
    if (limitBadge) {
        if (orderType === '구매') {
            limitBadge.textContent = `1회 구매 한도: ${maxLimit.toLocaleString()}개`;
            limitBadge.className = 'text-[11px] font-bold text-blue-700 bg-blue-50 px-2 py-0.5 rounded';
            if (maxLimit > 0 && qty > maxLimit) {
                qty = maxLimit;
                qtyInput.value = maxLimit;
            }
        } else {
            limitBadge.textContent = '판매 한도: 무제한';
            limitBadge.className = 'text-[11px] font-bold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded';
        }
    }

    const bSize = Number(item.bundle_size) || 100;
    document.getElementById('order-bundle-info').textContent = `1세트(칸) = ${bSize.toLocaleString()}개`;
    document.getElementById('order-set-calc').textContent = formatBundleText(qty, bSize);

    const unitPrice = orderType === '구매' ? item.sell_price : item.buy_price;
    document.getElementById('order-total-display').textContent = `${(unitPrice * qty).toLocaleString()} 원`;
};

function addToCart() {
    const item = getSelectedOrderItem();
    if (!item) return alert('품목을 먼저 선택해 주세요.');

    const orderType = document.querySelector('input[name="orderType"]:checked')?.value || '구매';
    const qty = parseInt(document.getElementById('order-qty').value) || 0;
    if (qty <= 0) return alert('수량을 1개 이상 입력해 주세요.');

    const maxLimit = getItemPurchaseLimit(item.id);
    if (orderType === '구매') {
        if (maxLimit <= 0) return alert('현재 구매 가능한 보유 재고가 없습니다.');
        if (qty > maxLimit) return alert(`단일 담당자 최대 보유량(${maxLimit.toLocaleString()}개)까지만 구매할 수 있습니다.`);
    }

    const unitPrice = orderType === '구매' ? item.sell_price : item.buy_price;
    const bSize = Number(item.bundle_size) || 100;
    const existing = cartItems.find(c => c.item_id === item.id && c.order_type === orderType);

    if (existing) {
        const nextQty = existing.quantity + qty;
        if (orderType === '구매' && nextQty > maxLimit) {
            return alert(`장바구니 합산 수량이 1회 최대 구매 한도(${maxLimit.toLocaleString()}개)를 초과합니다.`);
        }
        existing.quantity = nextQty;
        existing.total_price = nextQty * unitPrice;
    } else {
        cartItems.push({
            item_id: item.id, order_type: orderType, item_name: item.name,
            quantity: qty, unit_price: unitPrice, total_price: qty * unitPrice, bundle_size: bSize
        });
    }
    renderCart();
}

function removeFromCart(idx) {
    cartItems.splice(idx, 1);
    renderCart();
}

function clearCart() {
    cartItems = [];
    renderCart();
}

function renderCart() {
    const listEl = document.getElementById('cart-items-list');
    const countEl = document.getElementById('cart-count');
    const grandEl = document.getElementById('cart-grand-total');
    if (!listEl) return;

    countEl.textContent = cartItems.length;
    if (cartItems.length === 0) {
        listEl.innerHTML = `<div class="text-center text-slate-400 py-3">장바구니가 비어 있습니다. 위에서 품목을 담아주세요.</div>`;
        grandEl.textContent = '0 원';
        return;
    }

    let grandTotal = 0;
    listEl.innerHTML = cartItems.map((c, idx) => {
        grandTotal += c.total_price;
        return `<div class="flex items-center justify-between bg-white p-2 rounded-lg border border-slate-200">
            <div>
                <span class="font-extrabold ${c.order_type === '구매' ? 'text-blue-700' : 'text-emerald-700'}">[${c.order_type}]</span>
                <span class="font-bold text-slate-900 ml-1">${c.item_name}</span>
                <div class="text-[11px] text-slate-500">${formatBundleText(c.quantity, c.bundle_size)} · ${c.total_price.toLocaleString()}원</div>
            </div>
            <button type="button" onclick="removeFromCart(${idx})" class="text-rose-600 hover:bg-rose-50 px-2 py-1 rounded font-bold">삭제</button>
        </div>`;
    }).join('');
    grandEl.textContent = `${grandTotal.toLocaleString()} 원`;
}

async function submitCartOrder(e) {
    e.preventDefault();
    if (cartItems.length === 0) return alert('먼저 [+ 장바구니에 품목 담기] 버튼으로 품목을 담아주세요.');

    const customerName = document.getElementById('order-customer').value.trim();
    const customerContact = document.getElementById('order-contact').value.trim();
    const isAnonymous = document.getElementById('order-anonymous').checked;

    const { error } = await db.rpc('jb_submit_cart_with_webhook', {
        p_items: cartItems, p_customer_name: customerName,
        p_customer_contact: customerContact, p_is_anonymous: isAnonymous
    });

    if (error) return alert('일괄 접수 중 오류가 발생했습니다: ' + error.message);

    alert(`✅ 총 ${cartItems.length}건의 장바구니 신청이 접수되었습니다!${isAnonymous ? '\n(홈페이지 현황판에는 익명으로 보호 표시됩니다.)' : ''}`);
    cartItems = [];
    renderCart();
    document.getElementById('order-form').reset();
    calculateOrderTotal();
    await fetchAllData(true);
}
// =========================================================
// [v6 확장 모듈 3/3] 직원 개인 재고 + 거래 승낙/인계 + 사내 매입 정산
// =========================================================
renderStaffWorkDashboard = function() {
    if (!loggedInStaff) return;
    document.getElementById('staff-work-title').textContent = `${loggedInStaff.name} (${loggedInStaff.role}) 업무 터미널`;
    document.getElementById('staff-work-subtitle').textContent = `소속: ${loggedInStaff.department} · 담당 품목 권한: ${loggedInStaff.assigned_item || '전체'}`;

    const statusEl = document.getElementById('staff-current-status-text');
    statusEl.textContent = loggedInStaff.is_online ? '● 현재 근무중 (홈페이지에 출근 표시됨)' : '○ 현재 퇴근 상태';
    statusEl.className = `text-lg font-extrabold mt-0.5 ${loggedInStaff.is_online ? 'text-emerald-600' : 'text-slate-500'}`;

    const itemsBody = document.getElementById('staff-items-body');
    const assigned = loggedInStaff.assigned_item || '전체';
    const myItems = assigned === '전체' ? itemsData : itemsData.filter(i => i.name === assigned);

    itemsBody.innerHTML = myItems.map(item => {
        const bSize = Number(item.bundle_size) || 100;
        const myRow = staffStocksData.find(s => Number(s.staff_id) === Number(loggedInStaff.id) && Number(s.item_id) === Number(item.id));
        const myQty = myRow ? Number(myRow.quantity) : 0;
        return `<tr>
            <td class="p-3 font-bold text-slate-500">${item.category}</td>
            <td class="p-3"><div class="font-extrabold text-slate-900">${item.name}</div><div class="text-[11px] text-slate-500">내 보유: ${formatBundleText(myQty, bSize)} (전체: ${item.stock.toLocaleString()}개)</div></td>
            <td class="p-3 text-right text-slate-600">판매가 ${item.buy_price.toLocaleString()}원 / 구매가 ${item.sell_price.toLocaleString()}원</td>
            <td class="p-3 text-right"><input type="number" id="staff-stock-input-${item.id}" value="${myQty}" min="0" class="border border-slate-300 rounded-lg px-2.5 py-1 w-24 text-right font-extrabold text-slate-900"></td>
            <td class="p-3 text-center"><button onclick="staffUpdateItemStock(${item.id})" class="bg-emerald-700 hover:bg-emerald-800 text-white font-bold px-3 py-1 rounded-lg">내 재고 저장</button></td>
        </tr>`;
    }).join('');

    const otherStaffOpts = staffData.filter(s => Number(s.id) !== Number(loggedInStaff.id)).map(s => `<option value="${s.id}">${s.name} (${s.role})</option>`).join('');
    const ordersBody = document.getElementById('staff-orders-body');

    ordersBody.innerHTML = ordersData.length === 0
        ? `<tr><td colspan="6" class="p-4 text-center text-slate-400">접수된 주문 내역이 없습니다.</td></tr>`
        : ordersData.map(ord => {
            const item = itemsData.find(i => i.name === ord.item_name);
            const bSize = item ? (Number(item.bundle_size) || 100) : 100;
            const badge = ord.status === '완료' ? 'bg-emerald-100 text-emerald-800' : ord.status === '진행중' ? 'bg-blue-100 text-blue-800' : ord.status === '취소' ? 'bg-rose-100 text-rose-700' : 'bg-amber-100 text-amber-800';
            return `<tr>
                <td class="p-3 font-bold ${ord.order_type === '구매' ? 'text-blue-700' : 'text-emerald-700'}">${ord.order_type}</td>
                <td class="p-3"><div class="font-bold text-slate-900">${ord.item_name}</div><div class="text-[11px] text-slate-500">${formatBundleText(ord.quantity, bSize)}</div></td>
                <td class="p-3 text-right font-extrabold">${ord.total_price.toLocaleString()}원</td>
                <td class="p-3"><div class="font-bold">${ord.customer_name} ${ord.is_anonymous ? '<span class="text-[10px] bg-slate-200 text-slate-700 px-1 rounded">익명</span>' : ''}</div><div class="text-[11px] text-slate-500">${ord.customer_contact}</div></td>
                <td class="p-3 text-center"><span class="px-2 py-0.5 rounded-full font-bold text-[11px] ${badge}">${ord.status}</span>${ord.processed_by ? `<div class="text-[10px] text-blue-700 font-bold mt-0.5">담당: ${ord.processed_by}</div>` : ''}</td>
                <td class="p-3 text-center space-y-1">
                    <div class="flex justify-center gap-1 flex-wrap">
                        ${ord.status === '대기중' ? `<button onclick="staffManageOrder(${ord.id}, 'accept')" class="bg-blue-600 hover:bg-blue-700 text-white px-2 py-1 rounded font-bold">거래 승낙</button>` : ''}
                        ${ord.status !== '완료' && ord.status !== '취소' ? `<button onclick="staffManageOrder(${ord.id}, 'complete')" class="bg-emerald-600 hover:bg-emerald-700 text-white px-2 py-1 rounded font-bold">완료 처리</button><button onclick="staffManageOrder(${ord.id}, 'cancel')" class="bg-slate-400 hover:bg-slate-500 text-white px-2 py-1 rounded font-bold">취소</button>` : ''}
                    </div>
                    ${(ord.status === '대기중' || ord.status === '진행중') && otherStaffOpts ? `<div class="flex justify-center items-center gap-1 pt-1"><select id="transfer-target-${ord.id}" class="border rounded px-1.5 py-0.5 text-[11px] bg-white">${otherStaffOpts}</select><button onclick="staffTransferOrder(${ord.id})" class="bg-amber-500 hover:bg-amber-600 text-slate-900 px-2 py-0.5 rounded font-bold text-[11px]">인계</button></div>` : ''}
                </td>
            </tr>`;
        }).join('');

    const partnerSel = document.getElementById('int-trade-partner');
    const itemSel = document.getElementById('int-trade-item');
    if (partnerSel) partnerSel.innerHTML = otherStaffOpts || `<option value="">다른 직원 없음</option>`;
    if (itemSel) {
        const prev = itemSel.value;
        itemSel.innerHTML = itemsData.map(i => `<option value="${i.id}">${i.name} (내부단가 ${Number(i.internal_price || 0).toLocaleString()}원)</option>`).join('');
        if (prev) itemSel.value = prev;
        fillInternalDefaultPrice();
    }
};

staffUpdateItemStock = async function(itemId) {
    if (!loggedInStaff) return;
    const newQty = Number(document.getElementById(`staff-stock-input-${itemId}`).value) || 0;
    const { error } = await db.rpc('jb_staff_update_personal_stock', { p_staff_id: loggedInStaff.id, p_pin: loggedInStaff.pin, p_item_id: itemId, p_new_qty: newQty });
    if (error) return alert('❌ ' + error.message);
    if (document.activeElement) document.activeElement.blur();
    pendingRealtimeSync = false;
    await fetchAllData(true);
    alert('✅ 내 개인 보유 재고 및 전체 합계가 반영되었습니다.');
};

async function staffManageOrder(orderId, action) {
    if (!loggedInStaff) return;
    const msg = action === 'accept' ? '이 거래를 승낙하고 담당자로 배정하시겠습니까?' : action === 'complete' ? '거래를 완료 처리하시겠습니까? (담당자 개인 재고가 자동 증감됩니다)' : '해당 주문을 취소하시겠습니까?';
    if (!confirm(msg)) return;
    const { error } = await db.rpc('jb_staff_manage_order', { p_staff_id: loggedInStaff.id, p_pin: loggedInStaff.pin, p_order_id: orderId, p_action: action });
    if (error) return alert('❌ ' + error.message);
    if (document.activeElement) document.activeElement.blur();
    pendingRealtimeSync = false;
    await fetchAllData(true);
}

async function staffTransferOrder(orderId) {
    if (!loggedInStaff) return;
    const targetId = Number(document.getElementById(`transfer-target-${orderId}`)?.value);
    if (!targetId || !confirm('선택한 직원에게 이 거래를 인계하시겠습니까?')) return;
    const { error } = await db.rpc('jb_staff_manage_order', { p_staff_id: loggedInStaff.id, p_pin: loggedInStaff.pin, p_order_id: orderId, p_action: 'transfer', p_target_staff_id: targetId });
    if (error) return alert('❌ ' + error.message);
    if (document.activeElement) document.activeElement.blur();
    pendingRealtimeSync = false;
    await fetchAllData(true);
    alert('✅ 담당자 인계가 완료되었습니다.');
}

function fillInternalDefaultPrice() {
    const item = itemsData.find(i => String(i.id) === String(document.getElementById('int-trade-item')?.value));
    const priceInput = document.getElementById('int-trade-price');
    if (item && priceInput) priceInput.value = Number(item.internal_price) || 0;
}

async function submitInternalTrade(e) {
    e.preventDefault();
    if (!loggedInStaff) return;
    const direction = document.getElementById('int-trade-dir').value;
    const partnerId = Number(document.getElementById('int-trade-partner').value);
    const itemId = Number(document.getElementById('int-trade-item').value);
    const quantity = Number(document.getElementById('int-trade-qty').value) || 0;
    const unitPrice = Number(document.getElementById('int-trade-price').value) || 0;
    if (!partnerId || quantity <= 0) return alert('상대 직원과 수량을 확인해 주세요.');

    const { error } = await db.rpc('jb_staff_internal_trade', { p_staff_id: loggedInStaff.id, p_pin: loggedInStaff.pin, p_direction: direction, p_partner_staff_id: partnerId, p_item_id: itemId, p_quantity: quantity, p_unit_price: unitPrice });
    if (error) return alert('❌ ' + error.message);
    if (document.activeElement) document.activeElement.blur();
    pendingRealtimeSync = false;
    await fetchAllData(true);
    alert('✅ 사내 물품 인계 및 정산 기록이 완료되었습니다.');
}

function renderAdminInternalTrades() {
    const tbody = document.getElementById('admin-internal-body');
    if (!tbody) return;
    if (internalTradesData.length === 0) {
        tbody.innerHTML = '<tr><td colspan="8" class="p-4 text-center text-slate-400">기록된 사내 인계·매입 내역이 없습니다.</td></tr>';
        return;
    }
    tbody.innerHTML = internalTradesData.map(tr => {
        const q = Number(tr.quantity).toLocaleString();
        const u = Number(tr.unit_price).toLocaleString();
        const t = Number(tr.total_price).toLocaleString();
        return `<tr class="hover:bg-slate-50">
            <td class="p-3"><input type="checkbox" class="int-chk" value="${tr.id}"></td>
            <td class="p-3 font-bold text-slate-800">${tr.from_staff_name}</td>
            <td class="p-3 font-bold text-blue-700">${tr.to_staff_name}</td>
            <td class="p-3 font-bold">${tr.item_name}</td>
            <td class="p-3 text-right font-bold">${q}개</td>
            <td class="p-3 text-right">${u}원</td>
            <td class="p-3 text-right font-extrabold text-amber-800">${t}원</td>
            <td class="p-3 text-center">
                <a href="javascript:void(0)" onclick="deleteSingle('jb_internal_trades', ${tr.id})" class="inline-block bg-rose-600 text-white px-2.5 py-1 rounded font-bold">삭제</a>
            </td>
        </tr>`;
    }).join('');
}
// =========================================================
// [v6.1 패치] 직원 업무 터미널에서 취소·완료 건 자동 숨김 (대기·진행중만 표시)
// =========================================================
const _origRenderStaffWorkDashboard = renderStaffWorkDashboard;
renderStaffWorkDashboard = function() {
    const allOrdersBackup = ordersData;
    ordersData = ordersData.filter(ord => ord.status === '대기중' || ord.status === '진행중');
    _origRenderStaffWorkDashboard();
    ordersData = allOrdersBackup;
};
// =========================================================
// [J&B 홀딩스 패치 1/2] 6단계 직급 · 사내 내부단가 컬럼 · 권한 판별
// =========================================================
window._jbHrModule = (function () {
  const MAX_STAFF = 20;
  const ROLES = ['수습사원', '베베사원', '줍줍사원', '부서팀장', '부대표', '대표이사'];
  const DEPTS = ['줍줍본부 (환경미화)', '베베본부 (산림벌목)', '제련·제작본부', '경영지원실'];

  function el(tag, props, children) {
    const node = document.createElement(tag);
    if (props) {
      Object.keys(props).forEach(k => {
        if (k === 'className') node.className = props[k];
        else if (k === 'textContent') node.textContent = props[k];
        else if (k === 'style') node.style.cssText = props[k];
        else if (k.startsWith('on') && typeof props[k] === 'function') node.addEventListener(k.slice(2).toLowerCase(), props[k]);
        else if (props[k] != null) node.setAttribute(k, String(props[k]));
      });
    }
    if (children) (Array.isArray(children) ? children : [children]).forEach(c => { if (c != null) node.appendChild(typeof c === 'string' ? document.createTextNode(c) : c); });
    return node;
  }

  function getStaffHrLevel() {
    if (!loggedInStaff || !loggedInStaff.role) return 0;
    const r = String(loggedInStaff.role);
    if (r.includes('대표이사')) return 3;
    if (r.includes('부대표')) return 2;
    if (r.includes('부서팀장')) return 1;
    return 0;
  }

  // 관리자 모달 [품목/단가·재고·세트 관리] 표에 '사내 내부단가(원)' 컬럼 추가
  function injectAdminInternalPrice() {
    const tbody = document.getElementById('admin-items-body');
    const thead = tbody?.closest('table')?.querySelector('thead tr');
    if (!thead || !tbody) return;

    if (!thead.querySelector('.jb-int-th')) {
      const th = el('th', { className: 'p-3 text-right jb-int-th', textContent: '사내 내부단가(원)' });
      thead.insertBefore(th, thead.children[5] || thead.lastElementChild);
    }

    Array.from(tbody.querySelectorAll('tr')).forEach(tr => {
      if (tr.querySelector('.jb-int-td')) return;
      const chk = tr.querySelector('.item-chk');
      const id = chk ? Number(chk.value) : null;
      const item = itemsData.find(i => Number(i.id) === id);
      if (!item) return;

      const inp = el('input', {
        type: 'number',
        id: 'edit-internal-' + id,
        value: String(Number(item.internal_price) || 0),
        min: '0',
        className: 'border border-amber-300 bg-amber-50/40 rounded px-2 py-1 w-24 text-right font-bold text-amber-900'
      });
      tr.insertBefore(el('td', { className: 'p-3 jb-int-td' }, inp), tr.children[5] || tr.lastElementChild);
    });
  }

  // 기존 품목 수정(updateItem) 시 internal_price 함께 저장되도록 확장
  const _origUpdateItem = window.updateItem;
  window.updateItem = async function (id) {
    const intInput = document.getElementById('edit-internal-' + id);
    if (intInput) {
      const internal_price = Math.max(0, Number(intInput.value) || 0);
      await db.from('jb_items').update({ internal_price }).eq('id', id);
    }
    await _origUpdateItem(id);
  };

  return { MAX_STAFF, ROLES, DEPTS, el, getStaffHrLevel, injectAdminInternalPrice };
})();
// =========================================================
// [J&B 홀딩스 패치 2/2] 업무 터미널 내 임직원 관리 패널 (대표이사·부대표·부서팀장)
// =========================================================
(function () {
  const M = window._jbHrModule;
  if (!M) return;
  const { MAX_STAFF, ROLES, DEPTS, el, getStaffHrLevel, injectAdminInternalPrice } = M;

  // 업무 터미널 하단에 임직원 관리 섹션 렌더링
  function renderStaffTerminalHrPanel() {
    const modalBox = document.querySelector('#staff-work-modal > div');
    if (!modalBox) return;

    const lv = getStaffHrLevel();
    let panel = document.getElementById('staff-terminal-hr-panel');
    if (lv < 1) {
      if (panel) panel.remove();
      return;
    }

    if (!panel) {
      panel = el('div', { id: 'staff-terminal-hr-panel', className: 'mt-6 pt-6 border-t-2 border-slate-200' });
      const scrollArea = modalBox.querySelector('.overflow-y-auto') || modalBox;
      scrollArea.appendChild(panel);
    }
    panel.innerHTML = '';

    const rankTitle = lv === 3 ? '👑 대표이사 임직원 총괄 관리' : lv === 2 ? '📊 부대표 임직원·인사 관리' : '📋 부서팀장 팀원 출퇴근 관리';
    const isFull = staffData.length >= MAX_STAFF;

    panel.appendChild(el('div', { className: 'flex items-center justify-between mb-3 flex-wrap gap-2' }, [
      el('div', {}, [
        el('h4', { className: 'font-extrabold text-slate-900 text-base', textContent: rankTitle }),
        el('p', { className: 'text-xs text-slate-500', textContent: lv === 3 ? '신규 채용, 직급 변경, PIN 초기화, 출퇴근 전환 및 해임 권한이 활성화되었습니다.' : lv === 2 ? '신규 채용, 직급 변경(대표이사 제외), PIN 초기화 및 출퇴근 전환이 가능합니다.' : '팀원 출퇴근 상태 전환 및 현황 조회가 가능합니다.' })
      ]),
      el('span', { className: 'text-xs font-extrabold px-3 py-1 rounded-full ' + (isFull ? 'bg-rose-100 text-rose-700' : 'bg-emerald-100 text-emerald-800'), textContent: '회사 정원: ' + staffData.length + ' / ' + MAX_STAFF + '명' })
    ]));

    // 부대표 이상(lv >= 2)일 때만 신규 임직원 추가 폼 표시
    if (lv >= 2 && !isFull) {
      const nameInp = el('input', { type: 'text', id: 'hr-new-name', placeholder: '닉네임', className: 'border rounded-lg px-2.5 py-1.5 text-xs font-bold w-24' });
      const roleSel = el('select', { id: 'hr-new-role', className: 'border rounded-lg px-2 py-1.5 text-xs font-bold bg-white' },
        (lv >= 3 ? ROLES : ROLES.filter(r => r !== '대표이사')).map(r => el('option', { value: r, textContent: r }))
      );
      const deptSel = el('select', { id: 'hr-new-dept', className: 'border rounded-lg px-2 py-1.5 text-xs bg-white' },
        DEPTS.map(d => el('option', { value: d, textContent: d }))
      );
      const phoneInp = el('input', { type: 'text', id: 'hr-new-phone', placeholder: '연락처(010-...)', className: 'border rounded-lg px-2.5 py-1.5 text-xs w-28' });
      const itemSel = el('select', { id: 'hr-new-item', className: 'border rounded-lg px-2 py-1.5 text-xs bg-white' },
        [el('option', { value: '전체', textContent: '전체 품목' }), ...itemsData.map(i => el('option', { value: i.name, textContent: i.name }))]
      );
      const pinInp = el('input', { type: 'text', id: 'hr-new-pin', value: '1111', placeholder: 'PIN', className: 'border rounded-lg px-2 py-1.5 text-xs w-16 text-center font-mono' });
      const addBtn = el('button', {
        type: 'button',
        className: 'bg-slate-900 hover:bg-slate-800 text-amber-400 font-extrabold text-xs px-3 py-1.5 rounded-lg',
        textContent: '+ 사원 등록',
        onclick: async () => {
          const name = nameInp.value.trim();
          const phone = phoneInp.value.trim();
          if (!name || !phone) return alert('닉네임과 연락처를 입력해 주세요.');
          const { error } = await db.rpc('jb_hr_add_staff', {
            p_actor_id: loggedInStaff.id, p_actor_pin: loggedInStaff.pin,
            p_name: name, p_role: roleSel.value, p_department: deptSel.value,
            p_phone: phone, p_assigned_item: itemSel.value, p_new_pin: pinInp.value.trim() || '1111'
          });
          if (error) return alert('❌ ' + error.message);
          await fetchAllData(true);
          alert('✅ [' + name + '] 사원이 등록되었습니다.');
        }
      });

      panel.appendChild(el('div', { className: 'flex flex-wrap items-center gap-2 bg-slate-50 p-3 rounded-xl border border-slate-200 mb-3' }, [nameInp, roleSel, deptSel, phoneInp, itemSel, pinInp, addBtn]));
    }

    // 임직원 목록 테이블
    const tbody = el('tbody', { className: 'divide-y divide-slate-200 bg-white text-xs' });
    staffData.forEach(st => {
      const isCeo = String(st.role || '').includes('대표이사');
      const canEditRow = lv >= 3 || (lv === 2 && !isCeo);

      const statusBtn = el('button', {
        type: 'button',
        className: 'px-2 py-1 rounded-full font-bold ' + (st.is_online ? 'bg-emerald-100 text-emerald-700' : 'bg-slate-200 text-slate-600'),
        textContent: st.is_online ? '● 근무중' : '○ 퇴근',
        onclick: async () => {
          const { error } = await db.rpc('jb_hr_toggle_online', {
            p_actor_id: loggedInStaff.id, p_actor_pin: loggedInStaff.pin,
            p_target_id: st.id, p_is_online: !st.is_online
          });
          if (error) return alert('❌ ' + error.message);
          await fetchAllData(true);
        }
      });

      const nameNode = canEditRow ? el('input', { type: 'text', id: 'hr-name-' + st.id, value: st.name, className: 'border rounded px-1.5 py-1 w-20 font-bold' }) : el('strong', { textContent: st.name });
      let roleNode;
      if (canEditRow) {
        const opts = lv >= 3 ? ROLES : ROLES.filter(r => r !== '대표이사');
        roleNode = el('select', { id: 'hr-role-' + st.id, className: 'border rounded px-1.5 py-1 bg-white font-bold' },
          (opts.includes(st.role) ? opts : [st.role, ...opts]).map(r => {
            const o = el('option', { value: r, textContent: r });
            if (r === st.role) o.selected = true;
            return o;
          })
        );
      } else {
        roleNode = el('span', { className: 'bg-amber-100 text-amber-800 font-bold px-2 py-0.5 rounded', textContent: st.role });
      }

      const deptNode = canEditRow
        ? el('select', { id: 'hr-dept-' + st.id, className: 'border rounded px-1.5 py-1 bg-white' },
            (DEPTS.includes(st.department) ? DEPTS : [st.department, ...DEPTS]).map(d => { const o = el('option', { value: d, textContent: d }); if (d === st.department) o.selected = true; return o; })
          )
        : el('span', { textContent: st.department || '-' });

      const phoneNode = canEditRow ? el('input', { type: 'text', id: 'hr-phone-' + st.id, value: st.phone || '', className: 'border rounded px-1.5 py-1 w-24' }) : el('span', { textContent: st.phone || '-' });
      const pinNode = canEditRow ? el('input', { type: 'text', id: 'hr-pin-' + st.id, value: st.pin_code || '1111', className: 'border rounded px-1.5 py-1 w-14 text-center font-mono' }) : el('span', { className: 'text-slate-400', textContent: '••••' });

      const actWrap = el('div', { className: 'flex justify-center gap-1' });
      if (canEditRow) {
        actWrap.appendChild(el('button', {
          type: 'button', className: 'bg-blue-600 text-white px-2 py-1 rounded font-bold', textContent: '저장',
          onclick: async () => {
            const { error } = await db.rpc('jb_hr_update_staff', {
              p_actor_id: loggedInStaff.id, p_actor_pin: loggedInStaff.pin, p_target_id: st.id,
              p_name: document.getElementById('hr-name-' + st.id).value.trim(),
              p_role: document.getElementById('hr-role-' + st.id).value,
              p_department: document.getElementById('hr-dept-' + st.id).value,
              p_phone: document.getElementById('hr-phone-' + st.id).value.trim(),
              p_assigned_item: st.assigned_item || '전체',
              p_new_pin: document.getElementById('hr-pin-' + st.id).value.trim() || '1111'
            });
            if (error) return alert('❌ ' + error.message);
            await fetchAllData(true);
            alert('✅ 수정되었습니다.');
          }
        }));
      }
      if (lv >= 3 && Number(st.id) !== Number(loggedInStaff.id)) {
        actWrap.appendChild(el('button', {
          type: 'button', className: 'bg-rose-600 text-white px-2 py-1 rounded font-bold', textContent: '해임',
          onclick: async () => {
            if (!confirm('[' + st.name + '] 직원을 정말 해임하시겠습니까?')) return;
            const { error } = await db.rpc('jb_hr_delete_staff', { p_actor_id: loggedInStaff.id, p_actor_pin: loggedInStaff.pin, p_target_id: st.id });
            if (error) return alert('❌ ' + error.message);
            await fetchAllData(true);
          }
        }));
      }

      tbody.appendChild(el('tr', {}, [
        el('td', { className: 'p-2.5 text-center' }, statusBtn),
        el('td', { className: 'p-2.5' }, nameNode),
        el('td', { className: 'p-2.5' }, roleNode),
        el('td', { className: 'p-2.5' }, deptNode),
        el('td', { className: 'p-2.5' }, phoneNode),
        el('td', { className: 'p-2.5 text-center' }, pinNode),
        el('td', { className: 'p-2.5 text-center' }, actWrap)
      ]));
    });

    const thead = el('thead', { className: 'bg-slate-100 text-slate-700 text-xs' },
      el('tr', {}, ['근무상태', '이름', '직급', '소속 본부', '연락처', 'PIN', '관리'].map(h => el('th', { className: 'p-2.5 text-left', textContent: h })))
    );
    panel.appendChild(el('div', { className: 'overflow-x-auto border border-slate-200 rounded-xl' }, el('table', { className: 'w-full' }, [thead, tbody])));
  }

  // 기존 렌더링 함수에 연결
  const _origRenderAdminItems = window.renderAdminItems;
  window.renderAdminItems = function () {
    _origRenderAdminItems();
    injectAdminInternalPrice();
  };

  const _origRenderStaffDash = window.renderStaffWorkDashboard;
  window.renderStaffWorkDashboard = function () {
    _origRenderStaffDash();
    renderStaffTerminalHrPanel();
  };
})();
// =========================================================
// [J&B 홀딩스 통합 패치 1/2] 로드맵 제어 + 시세판 + 구매 직원선택
// =========================================================
window._jbUpgradeModule = (function () {
  const STATUS_LIST = ['거래가능', '재고부족', '준비중', '매입중단', '판매중단', '거래중단'];

  async function syncRoadmapBadges() {
    const { data } = await db.rpc('jb_get_roadmap');
    if (!data) return;
    const map = {};
    data.forEach(r => { map[r.key] = r.value; });

    [1, 2, 3].forEach(idx => {
      const val = map['roadmap_' + idx];
      if (!val) return;
      const badge = document.getElementById('roadmap-badge-' + idx);
      if (badge) {
        badge.textContent = (val === '가동중' ? '● ' : '○ ') + val;
        badge.className = val === '가동중'
          ? 'text-emerald-400 font-bold'
          : val === '준비중'
          ? 'text-amber-400 font-bold'
          : 'text-slate-400';
        const adminSel = document.getElementById('admin-roadmap-' + idx);
      if (adminSel) adminSel.value = val;
      }
    });
  }

  function injectAdminRoadmapControl() {
    const secTab = document.getElementById('admin-tab-security') || document.getElementById('setting-admin-pw')?.closest('.admin-tab-content');
    if (!secTab || document.getElementById('jb-roadmap-admin-box')) return;

    const box = document.createElement('div');
    box.id = 'jb-roadmap-admin-box';
    box.className = 'bg-slate-50 border border-slate-200 rounded-xl p-4 mt-4';
    box.innerHTML = `
      <h4 class="font-extrabold text-slate-900 text-sm mb-2">🚀 회사 확장 로드맵 단계별 상태 설정</h4>
      <div class="grid grid-cols-1 md:grid-cols-3 gap-2 text-xs">
        <div>
          <label class="font-bold text-slate-600 block mb-1">1단계. 환경미화 & 벌목</label>
          <select id="admin-roadmap-1" class="w-full border rounded-lg px-2 py-1.5 bg-white font-bold">
            <option value="가동중">가동중</option><option value="준비중">준비중</option><option value="확장예정">확장예정</option>
          </select>
        </div>
        <div>
          <label class="font-bold text-slate-600 block mb-1">2단계. 광물 제련 / 주괴</label>
          <select id="admin-roadmap-2" class="w-full border rounded-lg px-2 py-1.5 bg-white font-bold">
            <option value="가동중">가동중</option><option value="준비중" selected>준비중</option><option value="확장예정">확장예정</option>
          </select>
        </div>
        <div>
          <label class="font-bold text-slate-600 block mb-1">3단계. 특수 부품 / 무기제작</label>
          <select id="admin-roadmap-3" class="w-full border rounded-lg px-2 py-1.5 bg-white font-bold">
            <option value="가동중">가동중</option><option value="준비중">준비중</option><option value="확장예정" selected>확장예정</option>
          </select>
        </div>
      </div>
      <button type="button" id="save-roadmap-btn" class="mt-3 bg-slate-900 hover:bg-slate-800 text-amber-400 font-extrabold text-xs px-4 py-2 rounded-lg">로드맵 상태 저장</button>
    `;
    secTab.appendChild(box);

    document.getElementById('save-roadmap-btn').addEventListener('click', async () => {
      const stages = new Array(1, 2, 3);
      for (let i = 0; i < stages.length; i++) {
        const idx = stages[i];
        const val = document.getElementById('admin-roadmap-' + idx).value;
        await db.rpc('jb_admin_update_setting', { p_password: currentAdminPw, p_key: 'roadmap_' + idx, p_value: val });
      }
      await syncRoadmapBadges();
      alert('✅ 회사 확장 로드맵 상태가 반영되었습니다.');
    });
  }

  window.renderPublicItems = function () {
    const buyBody = document.getElementById('public-buy-items-body');
    const sellBody = document.getElementById('public-sell-items-body');
    const filtered = currentCategory === '전체' ? itemsData : itemsData.filter(i => i.category === currentCategory);

    if (filtered.length === 0) {
      buyBody.innerHTML = `<tr><td colspan="5" class="py-6 text-center text-slate-400 text-xs">등록된 품목이 없습니다.</td></tr>`;
      sellBody.innerHTML = `<tr><td colspan="5" class="py-6 text-center text-slate-400 text-xs">등록된 품목이 없습니다.</td></tr>`;
      return;
    }

    buyBody.innerHTML = filtered.map(item => {
      const bSize = Number(item.bundle_size) || 100;
      const isStopped = ['준비중', '매입중단', '거래중단'].includes(item.status);
      const label = item.status === '매입중단' ? '매입중단' : item.status === '거래중단' ? '거래중단' : item.status === '준비중' ? '준비중' : '판매가능';
      const badge = isStopped ? 'bg-rose-50 text-rose-700 border-rose-200' : 'bg-emerald-50 text-emerald-700 border-emerald-200';
      return `<tr onclick="${isStopped ? `alert('현재 [${label}] 상태인 품목입니다.')` : `selectOrderItemAndType(${item.id}, '판매')`}" class="${isStopped ? 'opacity-60 cursor-not-allowed' : 'hover:bg-emerald-50/50 cursor-pointer'} transition">
        <td class="py-3 px-4 text-xs font-bold text-slate-500">${item.category}</td>
        <td class="py-3 px-4 font-extrabold text-slate-900">${item.name}</td>
        <td class="py-3 px-4 text-center text-xs text-slate-600 font-semibold">${bSize.toLocaleString()}개 / 1세트</td>
        <td class="py-3 px-4 text-right font-extrabold text-emerald-700">${item.buy_price.toLocaleString()}원</td>
        <td class="py-3 px-4 text-center"><span class="text-[11px] font-bold px-2 py-0.5 rounded-full border ${badge}">${label}</span></td>
      </tr>`;
    }).join('');

    sellBody.innerHTML = filtered.map(item => {
      const maxLimit = getItemPurchaseLimit(item.id);
      const breakdown = getStaffStockBreakdown(item.id);
      const isStopped = ['준비중', '판매중단', '거래중단'].includes(item.status);
      const badge = isStopped
        ? 'bg-rose-50 text-rose-700 border-rose-200'
        : item.status === '거래가능' ? 'bg-blue-50 text-blue-700 border-blue-200' : 'bg-amber-50 text-amber-700 border-amber-200';
      return `<tr onclick="${isStopped ? `alert('현재 [${item.status}] 상태인 품목입니다.')` : `selectOrderItemAndType(${item.id}, '구매')`}" class="${isStopped ? 'opacity-60 cursor-not-allowed' : 'hover:bg-blue-50/50 cursor-pointer'} transition">
        <td class="py-3 px-4 text-xs font-bold text-slate-500">${item.category}</td>
        <td class="py-3 px-4 font-extrabold text-slate-900">${item.name}</td>
        <td class="py-3 px-4 text-right font-extrabold text-blue-700">${item.sell_price.toLocaleString()}원</td>
        <td class="py-3 px-4 text-right">
          <div class="font-extrabold text-slate-900">총 ${item.stock.toLocaleString()}개 <span class="text-[11px] text-blue-700 font-bold">(최대 ${maxLimit.toLocaleString()}개)</span></div>
          <div class="text-[11px] text-slate-500">${breakdown}</div>
        </td>
        <td class="py-3 px-4 text-center"><span class="text-[11px] font-bold px-2 py-0.5 rounded-full border ${badge}">${item.status}</span></td>
      </tr>`;
    }).join('');
  };

  function ensureStaffHandlerSelect() {
    const qtyInput = document.getElementById('order-qty');
    if (!qtyInput) return;
    let wrap = document.getElementById('order-handler-wrap');
    if (!wrap) {
      wrap = document.createElement('div');
      wrap.id = 'order-handler-wrap';
      wrap.className = 'mt-3 bg-blue-50/70 border border-blue-200 rounded-xl p-2.5';
      wrap.innerHTML = `
        <label class="block text-xs font-extrabold text-blue-900 mb-1">👷 구매 담당 직원 선택 (재고 보유자 · 디스코드 자동 호출)</label>
        <select id="order-handler-select" class="w-full border border-blue-300 rounded-lg px-2.5 py-1.5 text-xs font-bold bg-white text-slate-900"></select>
      `;
      const targetContainer = qtyInput.closest('div')?.parentElement || qtyInput.parentElement;
      targetContainer.insertAdjacentElement('afterend', wrap);
      document.getElementById('order-handler-select').addEventListener('change', () => calculateOrderTotal());
    }

    const orderType = document.querySelector('input[name="orderType"]:checked')?.value || '구매';
    if (orderType !== '구매') {
      wrap.classList.add('hidden');
      return;
    }
    wrap.classList.remove('hidden');

    const item = getSelectedOrderItem();
    const sel = document.getElementById('order-handler-select');
    const prev = sel.value;
    if (!item) {
      sel.innerHTML = '<option value="">품목을 먼저 선택하세요</option>';
      return;
    }

    const holders = staffStocksData
      .filter(s => Number(s.item_id) === Number(item.id) && Number(s.quantity) > 0)
      .map(s => {
        const st = staffData.find(x => Number(x.id) === Number(s.staff_id));
        return st ? { staff: st, qty: Number(s.quantity) } : null;
      })
      .filter(Boolean)
      .sort((a, b) => Number(b.staff.is_online) - Number(a.staff.is_online) || b.qty - a.qty);

    if (holders.length === 0) {
      sel.innerHTML = '<option value="">개별 배정 재고 보유 직원 없음 (공용 재고)</option>';
    } else {
      sel.innerHTML = holders.map(h => {
        const onlineTag = h.staff.is_online ? '🟢근무중' : '⚪퇴근';
        return `<option value="${h.staff.name}" data-max="${h.qty}">${onlineTag} ${h.staff.name} (${h.staff.role}) — 보유 ${h.qty.toLocaleString()}개</option>`;
      }).join('');
      if (prev && holders.some(h => h.staff.name === prev)) sel.value = prev;
    }
  }

  return { STATUS_LIST, syncRoadmapBadges, injectAdminRoadmapControl, ensureStaffHandlerSelect };
})();
// =========================================================
// [J&B 홀딩스 통합 패치 2/2] 장바구니 담당자 연동 + 업무터미널 중단제어/디코ID
// =========================================================
(function () {
  const U = window._jbUpgradeModule;
  if (!U) return;
  const { STATUS_LIST, syncRoadmapBadges, injectAdminRoadmapControl, ensureStaffHandlerSelect } = U;

  const _prevCalcTotal = window.calculateOrderTotal;
  window.calculateOrderTotal = function () {
    ensureStaffHandlerSelect();
    _prevCalcTotal();

    const orderType = document.querySelector('input[name="orderType"]:checked')?.value || '구매';
    const sel = document.getElementById('order-handler-select');
    if (orderType === '구매' && sel && sel.selectedOptions[0]?.dataset?.max) {
      const staffMax = Number(sel.selectedOptions[0].dataset.max);
      const qtyInput = document.getElementById('order-qty');
      const limitBadge = document.getElementById('order-limit-badge');
      if (limitBadge) limitBadge.textContent = `선택 직원 보유 한도: ${staffMax.toLocaleString()}개`;
      if (Number(qtyInput.value) > staffMax) {
        qtyInput.value = staffMax;
        _prevCalcTotal();
      }
    }
  };

  const _prevAddToCart = window.addToCart;
  window.addToCart = function () {
    const item = getSelectedOrderItem();
    const orderType = document.querySelector('input[name="orderType"]:checked')?.value || '구매';
    if (item) {
      if (orderType === '판매' && ['준비중', '매입중단', '거래중단'].includes(item.status)) {
        return alert(`현재 [${item.status}] 상태이므로 판매 신청이 불가합니다.`);
      }
      if (orderType === '구매' && ['준비중', '판매중단', '거래중단'].includes(item.status)) {
        return alert(`현재 [${item.status}] 상태이므로 구매 신청이 불가합니다.`);
      }
    }
    _prevAddToCart();
    if (orderType === '구매' && item) {
      const handlerName = document.getElementById('order-handler-select')?.value || '';
      const target = cartItems.find(c => c.item_id === item.id && c.order_type === '구매');
      if (target) {
        target.handler_name = handlerName;
        renderCart();
      }
    }
  };

  const _prevRenderCart = window.renderCart;
  window.renderCart = function () {
    _prevRenderCart();
    const listEl = document.getElementById('cart-items-list');
    if (!listEl || cartItems.length === 0) return;
    Array.from(listEl.children).forEach((row, idx) => {
      const c = cartItems[idx];
      if (c && c.handler_name && !row.querySelector('.cart-handler-tag')) {
        const tag = document.createElement('span');
        tag.className = 'cart-handler-tag ml-1.5 text-[11px] font-bold text-blue-700 bg-blue-50 px-1.5 py-0.5 rounded';
        tag.textContent = '담당: ' + c.handler_name;
        row.querySelector('div')?.appendChild(tag);
      }
    });
  };

  const _prevRenderStaffDash = window.renderStaffWorkDashboard;
  window.renderStaffWorkDashboard = function () {
    _prevRenderStaffDash();
    if (!loggedInStaff) return;

    const lv = window._jbHrModule ? window._jbHrModule.getStaffHrLevel() : 0;
    const itemsBody = document.getElementById('staff-items-body');
    const thead = itemsBody?.closest('table')?.querySelector('thead tr');

    if (lv >= 1 && thead && itemsBody) {
      if (!thead.querySelector('.jb-staff-status-th')) {
        const th = document.createElement('th');
        th.className = 'p-3 text-center jb-staff-status-th';
        th.textContent = '거래 상태(중단 제어)';
        thead.appendChild(th);
      }

      const assigned = loggedInStaff.assigned_item || '전체';
      const myItems = assigned === '전체' ? itemsData : itemsData.filter(i => i.name === assigned);

      Array.from(itemsBody.querySelectorAll('tr')).forEach((tr, idx) => {
        const item = myItems[idx];
        if (!item || tr.querySelector('.jb-staff-status-td')) return;

        const td = document.createElement('td');
        td.className = 'p-3 text-center jb-staff-status-td';
        const sel = document.createElement('select');
        sel.className = 'border border-slate-300 rounded-lg px-2 py-1 text-xs font-bold bg-white';
        STATUS_LIST.forEach(st => {
          const opt = document.createElement('option');
          opt.value = st;
          opt.textContent = st;
          if (item.status === st) opt.selected = true;
          sel.appendChild(opt);
        });
        sel.addEventListener('change', async () => {
          const { error } = await db.rpc('jb_staff_update_item_status', {
            p_staff_id: loggedInStaff.id,
            p_pin: loggedInStaff.pin,
            p_item_id: item.id,
            p_status: sel.value
          });
          if (error) return alert('❌ ' + error.message);
          await fetchAllData(true);
          alert(`✅ [${item.name}] 상태가 [${sel.value}](으)로 변경되었습니다.`);
        });
        td.appendChild(sel);
        tr.appendChild(td);
      });
    }

    const hrPanel = document.getElementById('staff-terminal-hr-panel');
    if (hrPanel && lv >= 2) {
      const addForm = hrPanel.querySelector('.bg-slate-50');
      if (addForm && !document.getElementById('hr-new-discord')) {
        const discInp = document.createElement('input');
        discInp.type = 'text';
        discInp.id = 'hr-new-discord';
        discInp.placeholder = '디스코드 ID (숫자)';
        discInp.className = 'border rounded-lg px-2.5 py-1.5 text-xs w-32 font-mono';
        const addBtn = addForm.querySelector('button');
        addForm.insertBefore(discInp, addBtn);

        const cloneBtn = addBtn.cloneNode(true);
        addBtn.replaceWith(cloneBtn);
        cloneBtn.addEventListener('click', async () => {
          const name = document.getElementById('hr-new-name').value.trim();
          const phone = document.getElementById('hr-new-phone').value.trim();
          if (!name || !phone) return alert('닉네임과 연락처를 입력해 주세요.');
          const { error } = await db.rpc('jb_hr_add_staff', {
            p_actor_id: loggedInStaff.id,
            p_actor_pin: loggedInStaff.pin,
            p_name: name,
            p_role: document.getElementById('hr-new-role').value,
            p_department: document.getElementById('hr-new-dept').value,
            p_phone: phone,
            p_assigned_item: document.getElementById('hr-new-item').value,
            p_new_pin: document.getElementById('hr-new-pin').value.trim() || '1111',
            p_discord_id: discInp.value.trim()
          });
          if (error) return alert('❌ ' + error.message);
          await fetchAllData(true);
          alert('✅ [' + name + '] 사원 및 디스코드 ID가 등록되었습니다.');
        });
      }

      const hrTable = hrPanel.querySelector('table');
      if (hrTable && !hrTable.querySelector('.jb-hr-disc-th')) {
        const hTr = hrTable.querySelector('thead tr');
        const dTh = document.createElement('th');
        dTh.className = 'p-2.5 text-left jb-hr-disc-th';
        dTh.textContent = '디스코드 ID';
        hTr.insertBefore(dTh, hTr.lastElementChild);

        Array.from(hrTable.querySelectorAll('tbody tr')).forEach((tr, idx) => {
          const st = staffData[idx];
          if (!st) return;
          const dTd = document.createElement('td');
          dTd.className = 'p-2.5';
          const inp = document.createElement('input');
          inp.type = 'text';
          inp.id = 'hr-disc-' + st.id;
          inp.value = st.discord_id || '';
          inp.placeholder = '18자리 숫자';
          inp.className = 'border rounded px-1.5 py-1 w-28 text-xs font-mono';
          dTd.appendChild(inp);
          tr.insertBefore(dTd, tr.lastElementChild);

          const saveBtn = tr.querySelector('button.bg-blue-600');
          if (saveBtn) {
            const newSave = saveBtn.cloneNode(true);
            saveBtn.replaceWith(newSave);
            newSave.addEventListener('click', async () => {
              const { error } = await db.rpc('jb_hr_update_staff', {
                p_actor_id: loggedInStaff.id,
                p_actor_pin: loggedInStaff.pin,
                p_target_id: st.id,
                p_name: document.getElementById('hr-name-' + st.id).value.trim(),
                p_role: document.getElementById('hr-role-' + st.id).value,
                p_department: document.getElementById('hr-dept-' + st.id).value,
                p_phone: document.getElementById('hr-phone-' + st.id).value.trim(),
                p_assigned_item: st.assigned_item || '전체',
                p_new_pin: document.getElementById('hr-pin-' + st.id).value.trim() || '1111',
                p_discord_id: inp.value.trim()
              });
              if (error) return alert('❌ ' + error.message);
              await fetchAllData(true);
              alert('✅ 수정되었습니다.');
            });
          }
        });
      }
    }
  };

  const _prevRenderAdminItems = window.renderAdminItems;
  window.renderAdminItems = function () {
    _prevRenderAdminItems();
    itemsData.forEach(item => {
      const sel = document.getElementById('edit-status-' + item.id);
      if (!sel) return;
      sel.innerHTML = STATUS_LIST.map(st => `<option value="${st}" ${item.status === st ? 'selected' : ''}>${st}</option>`).join('');
    });
    injectAdminRoadmapControl();
  };

  setTimeout(() => {
    syncRoadmapBadges();
    ensureStaffHandlerSelect();
  }, 500);
})();
