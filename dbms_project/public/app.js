// ============================================================
// HOSTEL MANAGEMENT SYSTEM — Shared Application Logic
// ============================================================

const API_BASE = '';

// ── API Utility ──
async function api(endpoint, options = {}) {
    try {
        const config = {
            headers: { 'Content-Type': 'application/json' },
            ...options,
        };
        if (config.body && typeof config.body === 'object') {
            config.body = JSON.stringify(config.body);
        }
        const res = await fetch(`${API_BASE}${endpoint}`, config);
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Something went wrong');
        return data;
    } catch (err) {
        showToast(err.message, 'error');
        throw err;
    }
}

// ── Toast Notifications ──
function showToast(message, type = 'info') {
    let container = document.querySelector('.toast-container');
    if (!container) {
        container = document.createElement('div');
        container.className = 'toast-container';
        document.body.appendChild(container);
    }

    const icons = { success: '✓', error: '✕', info: 'ℹ' };
    const toast = document.createElement('div');
    toast.className = `toast ${type}`;
    toast.innerHTML = `
    <span class="toast-icon">${icons[type] || icons.info}</span>
    <span class="toast-message">${message}</span>
  `;
    container.appendChild(toast);

    setTimeout(() => {
        toast.style.animation = 'slideInRight 0.3s ease reverse';
        setTimeout(() => toast.remove(), 300);
    }, 3000);
}

// ── Modal Utility ──
function openModal(id) {
    document.getElementById(id).classList.add('active');
}

function closeModal(id) {
    document.getElementById(id).classList.remove('active');
}

// Close modal on overlay click
document.addEventListener('click', (e) => {
    if (e.target.classList.contains('modal-overlay')) {
        e.target.classList.remove('active');
    }
});

// ── Sidebar Navigation ──
function getSidebarHTML(activePage) {
    const links = [
        { href: '/', icon: '📊', label: 'Dashboard', page: 'dashboard' },
        { href: '/students.html', icon: '👨‍🎓', label: 'Students', page: 'students' },
        { href: '/rooms.html', icon: '🏠', label: 'Rooms', page: 'rooms' },
        { href: '/fees.html', icon: '💰', label: 'Fees', page: 'fees' },
        { href: '/complaints.html', icon: '📋', label: 'Complaints', page: 'complaints' },
    ];

    return `
    <div class="sidebar-brand">
      <div class="brand-icon">🏨</div>
      <div>
        <h1>HostelHub</h1>
        <p>Management System</p>
      </div>
    </div>
    <nav class="sidebar-nav">
      <div class="nav-section">
        <div class="nav-section-title">Main Menu</div>
        ${links.map(l => `
          <a href="${l.href}" class="nav-link ${l.page === activePage ? 'active' : ''}">
            <span class="nav-icon">${l.icon}</span>
            <span>${l.label}</span>
          </a>
        `).join('')}
      </div>
      <div class="nav-section">
        <div class="nav-section-title">Info</div>
        <a href="#" class="nav-link" onclick="showAbout(); return false;">
          <span class="nav-icon">ℹ️</span>
          <span>About Project</span>
        </a>
      </div>
    </nav>
    <div class="sidebar-footer">
      <p>DBMS Mini Project © 2026</p>
    </div>
  `;
}

function initSidebar(activePage) {
    const sidebar = document.querySelector('.sidebar');
    if (sidebar) sidebar.innerHTML = getSidebarHTML(activePage);
}

// ── About Dialog ──
function showAbout() {
    showToast('Hostel Management System — DBMS Mini Project', 'info');
}

// ── Format Currency ──
function formatCurrency(amount) {
    return '₹' + Number(amount).toLocaleString('en-IN');
}

// ── Format Date ──
function formatDate(dateStr) {
    if (!dateStr) return '—';
    return new Date(dateStr).toLocaleDateString('en-IN', {
        day: '2-digit', month: 'short', year: 'numeric'
    });
}

// ── Badge HTML ──
function getStatusBadge(status) {
    const colors = {
        'Active': 'green', 'Inactive': 'gray', 'Graduated': 'blue',
        'Available': 'green', 'Full': 'red', 'Maintenance': 'orange',
        'Paid': 'green', 'Pending': 'orange', 'Overdue': 'red',
        'Open': 'blue', 'In Progress': 'orange', 'Resolved': 'green', 'Closed': 'gray',
        'Low': 'green', 'Medium': 'orange', 'High': 'red', 'Critical': 'purple',
    };
    return `<span class="badge badge-${colors[status] || 'gray'}">${status}</span>`;
}

// ── Confirm Delete ──
function confirmDelete(name) {
    return confirm(`Are you sure you want to delete "${name}"? This action cannot be undone.`);
}

// ── Mobile Menu Toggle ──
function toggleMobileMenu() {
    document.querySelector('.sidebar').classList.toggle('open');
}
