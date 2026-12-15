/**
 * KEBSEND ALL-IN-ONE WEB PLATFORM: DECOUPLED SPA & DASHBOARD ENGINE
 * Handles View Routing (Landing vs Auth vs Dashboard), Dark Mode, API Keys & SMS Dispatch
 */

let currentUser = null;
// Storage keys (renamed from the old Textora brand; old values are migrated once)
const AUTH_TOKEN_KEY = 'kebsend_auth_token';
const THEME_KEY = 'kebsend_theme';
migrateLegacyStorage();
let currentAuthToken = localStorage.getItem(AUTH_TOKEN_KEY) || null;
let currentCustomSenderIdFee = 8.0;
let pendingVerificationEmail = '';

function migrateLegacyStorage() {
  try {
    [['textora_auth_token', 'kebsend_auth_token'], ['textora_theme', 'kebsend_theme']].forEach(([oldKey, newKey]) => {
      const oldVal = localStorage.getItem(oldKey);
      if (oldVal !== null && localStorage.getItem(newKey) === null) localStorage.setItem(newKey, oldVal);
      if (oldVal !== null) localStorage.removeItem(oldKey);
    });
  } catch (e) { /* storage unavailable */ }
}

document.addEventListener('DOMContentLoaded', () => {
  initTheme();
  initPasswordToggles();
  initComposerPreview();
  initAudienceSwitcher();
  initRouter();
  initAuthForms();
  initDashboardWorkspace();
  initPricingCalculator();
  initSenderIdValidator();
  initApiCodeSnippets();
  loadPublicPlans();
  loadEmailPricing();
  initMobileNavMenu();
  checkAuthAndInitialize();
});

/* --------------------------------------------------------------------------
   1. THEME ENGINE (DARK / LIGHT MODE)
   -------------------------------------------------------------------------- */
function initTheme() {
  const toggleBtn = document.getElementById('btn-theme-toggle');
  const iconSun = document.getElementById('theme-icon-sun');
  const iconMoon = document.getElementById('theme-icon-moon');

  // No saved choice yet: follow the phone or computer's own light/dark setting.
  const savedTheme = localStorage.getItem(THEME_KEY) || (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  document.documentElement.setAttribute('data-theme', savedTheme);
  updateThemeIcons(savedTheme);

  if (toggleBtn) {
    toggleBtn.addEventListener('click', () => {
      const current = document.documentElement.getAttribute('data-theme') || 'light';
      const next = current === 'dark' ? 'light' : 'dark';
      document.documentElement.setAttribute('data-theme', next);
      localStorage.setItem(THEME_KEY, next);
      updateThemeIcons(next);
      if (typeof renderOverviewStats === 'function') renderOverviewStats();
    });
  }

  function updateThemeIcons(theme) {
    if (theme === 'dark') {
      if (iconSun) iconSun.classList.remove('hidden');
      if (iconMoon) iconMoon.classList.add('hidden');
    } else {
      if (iconSun) iconSun.classList.add('hidden');
      if (iconMoon) iconMoon.classList.remove('hidden');
    }
  }
}

/* --------------------------------------------------------------------------
   2. VIEW ROUTER (LANDING VS AUTH VS DASHBOARD)
   -------------------------------------------------------------------------- */
function initRouter() {
  // Hash routing
  window.addEventListener('hashchange', handleRoute);

  // Link route triggers
  document.querySelectorAll('.nav-route-link').forEach(link => {
    link.addEventListener('click', (e) => {
      e.preventDefault();
      const view = link.getAttribute('data-view');
      navigate(view);
    });
  });

  // CTA buttons gating to Register
  document.querySelectorAll('.cta-gate-register').forEach(btn => {
    btn.addEventListener('click', () => {
      if (currentUser) {
        navigate('dashboard');
      } else {
        navigate('register');
      }
    });
  });

  // Auth switch buttons
  document.querySelectorAll('.switch-auth-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const target = btn.getAttribute('data-target');
      navigate(target);
    });
  });

  // Sign out button
  const btnLogout = document.getElementById('btn-logout');
  if (btnLogout) {
    btnLogout.addEventListener('click', () => {
      localStorage.removeItem(AUTH_TOKEN_KEY);
      currentAuthToken = null;
      currentUser = null;
      updateNavAuthState();
      navigate('landing');
    });
  }
}

function handleRoute() {
  const urlParams = new URLSearchParams(window.location.search);
  const resetToken = urlParams.get('token');
  if (window.location.pathname === '/reset-password' || resetToken) {
    navigate('reset', false);
    return;
  }
  const rawHash = window.location.hash.replace('#', '') || 'landing';
  const cleanHash = rawHash.split('?')[0].split('-')[0];
  if (['landing', 'login', 'register', 'forgot', 'reset', 'dashboard'].includes(cleanHash)) {
    navigate(cleanHash, false);
  }
  if (currentAuthToken) {
    checkPendingPayments();
  }
}

function navigate(viewName, updateHash = true) {
  if (updateHash) {
    window.location.hash = '#' + viewName;
  }

  const landingView = document.getElementById('view-landing');
  const authView = document.getElementById('view-auth');
  const dashboardView = document.getElementById('view-dashboard');
  const landingNav = document.getElementById('landing-nav-links');
  const mobileNavToggle = document.getElementById('btn-mobile-nav-toggle');
  const mobileNavDropdown = document.getElementById('mobile-nav-dropdown');
  const mobileIconOpen = document.getElementById('mobile-menu-icon-open');
  const mobileIconClose = document.getElementById('mobile-menu-icon-close');

  document.documentElement.classList.toggle('ks-in-dash', viewName === 'dashboard');
  if (mobileNavDropdown) mobileNavDropdown.classList.add('hidden');
  if (mobileIconOpen) mobileIconOpen.classList.remove('hidden');
  if (mobileIconClose) mobileIconClose.classList.add('hidden');

  if (mobileNavToggle) {
    if (viewName === 'landing') {
      mobileNavToggle.classList.remove('hidden');
    } else {
      mobileNavToggle.classList.add('hidden');
    }
  }

  const authLoginPanel = document.getElementById('auth-panel-login');
  const authRegPanel = document.getElementById('auth-panel-register');
  const authForgotPanel = document.getElementById('auth-panel-forgot');
  const authResetPanel = document.getElementById('auth-panel-reset');
  const authVerifyPanel = document.getElementById('auth-panel-verify');

  const mobileDashSubnav = document.getElementById('mobile-dash-subnav');
  if (mobileDashSubnav) {
    if (viewName === 'dashboard') {
      mobileDashSubnav.classList.remove('hidden');
      mobileDashSubnav.classList.add('block', 'md:hidden');
    } else {
      mobileDashSubnav.classList.add('hidden');
      mobileDashSubnav.classList.remove('block', 'md:hidden');
    }
  }

  // Hide all views first
  if (landingView) landingView.classList.add('hidden');
  if (authView) authView.classList.add('hidden');
  if (dashboardView) dashboardView.classList.add('hidden');

  if (viewName === 'dashboard') {
    if (!currentAuthToken || !currentUser) {
      navigate('login');
      return;
    }
    if (dashboardView) dashboardView.classList.remove('hidden');
    const navDashboardBtn = document.getElementById('nav-btn-dashboard');
    if (navDashboardBtn) navDashboardBtn.classList.add('hidden');
    if (landingNav) {
      landingNav.classList.add('hidden', 'hidden-nav');
      landingNav.style.display = 'none';
    }
    loadDashboardData();
  } else if (viewName === 'login') {
    if (authView) authView.classList.remove('hidden');
    if (authLoginPanel) authLoginPanel.classList.remove('hidden');
    if (authRegPanel) authRegPanel.classList.add('hidden');
    if (authForgotPanel) authForgotPanel.classList.add('hidden');
    if (authResetPanel) authResetPanel.classList.add('hidden');
    if (authVerifyPanel) authVerifyPanel.classList.add('hidden');
    if (landingNav) {
      landingNav.classList.add('hidden', 'hidden-nav');
      landingNav.style.display = 'none';
    }
  } else if (viewName === 'register') {
    if (authView) authView.classList.remove('hidden');
    if (authLoginPanel) authLoginPanel.classList.add('hidden');
    if (authRegPanel) authRegPanel.classList.remove('hidden');
    if (authForgotPanel) authForgotPanel.classList.add('hidden');
    if (authResetPanel) authResetPanel.classList.add('hidden');
    if (authVerifyPanel) authVerifyPanel.classList.add('hidden');
    if (landingNav) {
      landingNav.classList.add('hidden', 'hidden-nav');
      landingNav.style.display = 'none';
    }
  } else if (viewName === 'forgot') {
    if (authView) authView.classList.remove('hidden');
    if (authLoginPanel) authLoginPanel.classList.add('hidden');
    if (authRegPanel) authRegPanel.classList.add('hidden');
    if (authForgotPanel) authForgotPanel.classList.remove('hidden');
    if (authResetPanel) authResetPanel.classList.add('hidden');
    if (authVerifyPanel) authVerifyPanel.classList.add('hidden');
    if (landingNav) {
      landingNav.classList.add('hidden', 'hidden-nav');
      landingNav.style.display = 'none';
    }
  } else if (viewName === 'reset') {
    if (authView) authView.classList.remove('hidden');
    if (authLoginPanel) authLoginPanel.classList.add('hidden');
    if (authRegPanel) authRegPanel.classList.add('hidden');
    if (authForgotPanel) authForgotPanel.classList.add('hidden');
    if (authResetPanel) authResetPanel.classList.remove('hidden');
    if (authVerifyPanel) authVerifyPanel.classList.add('hidden');
    if (landingNav) {
      landingNav.classList.add('hidden', 'hidden-nav');
      landingNav.style.display = 'none';
    }
  } else if (viewName === 'verify') {
    if (authView) authView.classList.remove('hidden');
    if (authLoginPanel) authLoginPanel.classList.add('hidden');
    if (authRegPanel) authRegPanel.classList.add('hidden');
    if (authForgotPanel) authForgotPanel.classList.add('hidden');
    if (authResetPanel) authResetPanel.classList.add('hidden');
    if (authVerifyPanel) authVerifyPanel.classList.remove('hidden');
    const emailDisp = document.getElementById('verify-email-display');
    if (emailDisp && pendingVerificationEmail) emailDisp.textContent = pendingVerificationEmail;
    const codeInput = document.getElementById('auth-verify-code');
    if (codeInput) {
      codeInput.value = '';
      setTimeout(() => codeInput.focus(), 100);
    }
    if (landingNav) {
      landingNav.classList.add('hidden', 'hidden-nav');
      landingNav.style.display = 'none';
    }
  } else {
    // landing
    if (landingView) landingView.classList.remove('hidden');
    const navDashboardBtn = document.getElementById('nav-btn-dashboard');
    if (navDashboardBtn && currentUser && currentAuthToken) navDashboardBtn.classList.remove('hidden');
    if (landingNav) {
      if (currentUser && currentAuthToken) {
        landingNav.classList.add('hidden', 'hidden-nav');
        landingNav.style.display = 'none';
      } else {
        landingNav.classList.remove('hidden', 'hidden-nav');
        landingNav.style.display = '';
      }
    }
    initScrollAnimations();
  }

  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function initMobileNavMenu() {
  const toggleBtn = document.getElementById('btn-mobile-nav-toggle');
  const dropdown = document.getElementById('mobile-nav-dropdown');
  const iconOpen = document.getElementById('mobile-menu-icon-open');
  const iconClose = document.getElementById('mobile-menu-icon-close');
  if (!toggleBtn || !dropdown) return;

  function closeMenu() {
    dropdown.classList.add('hidden');
    if (iconOpen) iconOpen.classList.remove('hidden');
    if (iconClose) iconClose.classList.add('hidden');
  }

  function openMenu() {
    dropdown.classList.remove('hidden');
    if (iconOpen) iconOpen.classList.add('hidden');
    if (iconClose) iconClose.classList.remove('hidden');
  }

  toggleBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    if (dropdown.classList.contains('hidden')) {
      openMenu();
    } else {
      closeMenu();
    }
  });

  document.querySelectorAll('.mobile-nav-link').forEach(link => {
    link.addEventListener('click', () => {
      closeMenu();
    });
  });

  document.addEventListener('click', (e) => {
    if (!dropdown.contains(e.target) && !toggleBtn.contains(e.target)) {
      closeMenu();
    }
  });
}

/* --------------------------------------------------------------------------
   3. AUTH FORMS (LOGIN & REGISTER)
   -------------------------------------------------------------------------- */
// Locks a form's submit button while its request runs, so a double-click or an
// impatient second tap cannot send the request (and a paid SMS code) twice.
function lockSubmit(form, busyText) {
  const btn = form.querySelector('button[type="submit"]');
  if (!btn || btn.disabled) return null;
  const original = btn.textContent;
  btn.disabled = true;
  btn.setAttribute('aria-busy', 'true');
  btn.textContent = busyText;
  return () => {
    btn.disabled = false;
    btn.removeAttribute('aria-busy');
    btn.textContent = original;
  };
}

// Keeps "Resend code" off for a number of seconds, with a visible countdown.
let resendTimer = null;
function startResendCooldown(seconds) {
  const btn = document.getElementById('btn-resend-verification');
  if (!btn) return;
  clearInterval(resendTimer);
  let left = Math.max(1, Math.round(seconds));
  btn.disabled = true;
  btn.classList.add('opacity-50', 'cursor-not-allowed');
  const tick = () => {
    if (left <= 0) {
      clearInterval(resendTimer);
      btn.disabled = false;
      btn.classList.remove('opacity-50', 'cursor-not-allowed');
      btn.textContent = 'Resend code';
      return;
    }
    btn.textContent = `Resend code in ${left}s`;
    left--;
  };
  tick();
  resendTimer = setInterval(tick, 1000);
}
function initAuthForms() {
  const formLogin = document.getElementById('form-auth-login');
  const formRegister = document.getElementById('form-auth-register');
  const loginError = document.getElementById('auth-login-error');
  const regError = document.getElementById('auth-reg-error');

  if (formLogin) {
    formLogin.addEventListener('submit', async (e) => {
      e.preventDefault();
      const unlock = lockSubmit(formLogin, 'Signing in...');
      if (!unlock) return;
      loginError.classList.add('hidden');
      const email = document.getElementById('auth-login-email').value.trim();
      const password = document.getElementById('auth-login-password').value;

      try {
        const res = await fetch('/api/auth/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email, password })
        });
        const data = await res.json();
        if (!res.ok || !data.ok) {
          if (data.requiresVerification && data.email) {
            pendingVerificationEmail = data.email;
            navigate('verify');
            startResendCooldown(60);
            const verifyMsg = document.getElementById('auth-verify-msg');
            if (verifyMsg) {
              verifyMsg.textContent = data.message || 'Please enter the 6-digit verification code sent to your email.';
              verifyMsg.classList.remove('hidden');
              verifyMsg.className = 'rounded-xl border px-4 py-3 text-sm font-medium bg-amber-50 text-amber-800 border-amber-200';
            }
            return;
          }
          loginError.textContent = data.message || 'Login failed';
          loginError.classList.remove('hidden');
          return;
        }

        currentAuthToken = data.token;
        localStorage.setItem(AUTH_TOKEN_KEY, currentAuthToken);
        currentUser = data.user;
        updateNavAuthState();
        navigate('dashboard');
      } catch (err) {
        loginError.textContent = 'Connection error: ' + err.message;
        loginError.classList.remove('hidden');
      } finally {
        unlock();
      }
    });
  }

  if (formRegister) {
    formRegister.addEventListener('submit', async (e) => {
      e.preventDefault();
      const unlock = lockSubmit(formRegister, 'Creating account...');
      if (!unlock) return;
      regError.classList.add('hidden');
      const name = document.getElementById('auth-reg-name').value.trim();
      const email = document.getElementById('auth-reg-email').value.trim();
      const phone = document.getElementById('auth-reg-phone').value.trim();
      const password = document.getElementById('auth-reg-password').value;

      try {
        const res = await fetch('/api/auth/register', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name, email, phone, password })
        });
        const data = await res.json();
        if (!res.ok || !data.ok) {
          regError.textContent = data.message || 'Registration failed';
          regError.classList.remove('hidden');
          return;
        }

        if (data.requiresVerification && data.email) {
          pendingVerificationEmail = data.email;
          navigate('verify');
          startResendCooldown(60);
          const verifyMsg = document.getElementById('auth-verify-msg');
          if (verifyMsg) {
            verifyMsg.textContent = data.message || 'We sent a 6-digit confirmation code to your email.';
            verifyMsg.classList.remove('hidden');
            verifyMsg.className = 'rounded-xl border px-4 py-3 text-sm font-medium bg-blue-50 text-blue-800 border-blue-200';
          }
          return;
        }

        currentAuthToken = data.token;
        localStorage.setItem(AUTH_TOKEN_KEY, currentAuthToken);
        currentUser = data.user;
        updateNavAuthState();
        navigate('dashboard');
      } catch (err) {
        regError.textContent = 'Connection error: ' + err.message;
        regError.classList.remove('hidden');
      } finally {
        unlock();
      }
    });
  }

  const formForgot = document.getElementById('form-auth-forgot');
  const forgotMsg = document.getElementById('auth-forgot-msg');
  if (formForgot) {
    formForgot.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (forgotMsg) {
        forgotMsg.classList.add('hidden');
        forgotMsg.className = 'text-xs font-mono';
      }
      const email = document.getElementById('auth-forgot-email').value.trim();
      const btn = formForgot.querySelector('button[type="submit"]');
      const originalText = btn ? btn.textContent : 'Send Reset Link';
      if (btn) {
        btn.disabled = true;
        btn.textContent = 'Sending...';
      }

      try {
        const res = await fetch('/api/auth/forgot-password', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email })
        });
        const data = await res.json();
        if (forgotMsg) {
          forgotMsg.textContent = data.message || 'If that email is registered, a reset link has been sent.';
          forgotMsg.classList.remove('hidden');
          forgotMsg.classList.add(res.ok && data.ok ? 'text-green-600' : 'text-red-600');
        }
        if (res.ok && data.ok) {
          formForgot.reset();
        }
      } catch (err) {
        if (forgotMsg) {
          forgotMsg.textContent = 'Connection error: ' + err.message;
          forgotMsg.classList.remove('hidden');
          forgotMsg.classList.add('text-red-600');
        }
      } finally {
        if (btn) {
          btn.disabled = false;
          btn.textContent = originalText;
        }
      }
    });
  }

  const formReset = document.getElementById('form-auth-reset');
  const resetMsg = document.getElementById('auth-reset-msg');
  if (formReset) {
    formReset.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (resetMsg) {
        resetMsg.classList.add('hidden');
        resetMsg.className = 'text-xs font-mono';
      }
      const password = document.getElementById('auth-reset-password').value;
      const confirm = document.getElementById('auth-reset-confirm').value;

      if (password !== confirm) {
        if (resetMsg) {
          resetMsg.textContent = 'Passwords do not match.';
          resetMsg.classList.remove('hidden');
          resetMsg.classList.add('text-red-600');
        }
        return;
      }

      const urlParams = new URLSearchParams(window.location.search);
      const token = urlParams.get('token') || (new URLSearchParams(window.location.hash.split('?')[1] || '')).get('token');
      if (!token) {
        if (resetMsg) {
          resetMsg.textContent = 'Missing reset token. Please use the link sent to your email.';
          resetMsg.classList.remove('hidden');
          resetMsg.classList.add('text-red-600');
        }
        return;
      }

      const btn = formReset.querySelector('button[type="submit"]');
      const originalText = btn ? btn.textContent : 'Update Password';
      if (btn) {
        btn.disabled = true;
        btn.textContent = 'Updating...';
      }

      try {
        const res = await fetch('/api/auth/reset-password', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ token, password })
        });
        const data = await res.json();
        if (!res.ok || !data.ok) {
          if (resetMsg) {
            resetMsg.textContent = data.message || 'Password reset failed.';
            resetMsg.classList.remove('hidden');
            resetMsg.classList.add('text-red-600');
          }
          return;
        }

        if (resetMsg) {
          resetMsg.textContent = data.message || 'Password updated successfully! Redirecting to sign in...';
          resetMsg.classList.remove('hidden');
          resetMsg.classList.add('text-green-600');
        }
        formReset.reset();
        setTimeout(() => {
          navigate('login');
        }, 2000);
      } catch (err) {
        if (resetMsg) {
          resetMsg.textContent = 'Connection error: ' + err.message;
          resetMsg.classList.remove('hidden');
          resetMsg.classList.add('text-red-600');
        }
      } finally {
        if (btn) {
          btn.disabled = false;
          btn.textContent = originalText;
        }
      }
    });
  }

  const formVerify = document.getElementById('form-auth-verify');
  const verifyMsg = document.getElementById('auth-verify-msg');
  const btnResend = document.getElementById('btn-resend-verification');

  if (formVerify) {
    formVerify.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (verifyMsg) {
        verifyMsg.classList.add('hidden');
        verifyMsg.className = 'rounded-xl border px-4 py-3 text-sm font-medium';
      }
      const code = document.getElementById('auth-verify-code').value.trim();
      const email = pendingVerificationEmail || document.getElementById('auth-reg-email')?.value.trim() || document.getElementById('auth-login-email')?.value.trim();

      const btn = formVerify.querySelector('button[type="submit"]');
      const originalText = btn ? btn.textContent : 'Verify & Activate Account';
      if (btn) {
        btn.disabled = true;
        btn.textContent = 'Verifying...';
      }

      try {
        const res = await fetch('/api/auth/verify-code', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email, code })
        });
        const data = await res.json();
        if (!res.ok || !data.ok) {
          if (verifyMsg) {
            verifyMsg.textContent = data.message || 'Verification failed';
            verifyMsg.classList.remove('hidden');
            verifyMsg.className = 'rounded-xl border px-4 py-3 text-sm font-medium bg-rose-50 text-rose-700 border-rose-200';
          }
          return;
        }

        currentAuthToken = data.token;
        localStorage.setItem(AUTH_TOKEN_KEY, currentAuthToken);
        currentUser = data.user;
        updateNavAuthState();
        navigate('dashboard');
      } catch (err) {
        if (verifyMsg) {
          verifyMsg.textContent = 'Connection error: ' + err.message;
          verifyMsg.classList.remove('hidden');
          verifyMsg.className = 'rounded-xl border px-4 py-3 text-sm font-medium bg-rose-50 text-rose-700 border-rose-200';
        }
      } finally {
        if (btn) {
          btn.disabled = false;
          btn.textContent = originalText;
        }
      }
    });
  }

  if (btnResend) {
    btnResend.addEventListener('click', async () => {
      const email = pendingVerificationEmail || document.getElementById('auth-reg-email')?.value.trim() || document.getElementById('auth-login-email')?.value.trim();
      if (!email) {
        alert('Please enter your email first.');
        return;
      }
      if (btnResend.disabled) return;
      btnResend.disabled = true;
      btnResend.textContent = 'Resending...';
      let cooldown = 60;
      try {
        const res = await fetch('/api/auth/resend-code', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email })
        });
        const data = await res.json();
        if (data.retryAfter) cooldown = data.retryAfter;
        else if (!res.ok) cooldown = 5;
        if (verifyMsg) {
          verifyMsg.textContent = data.message || (res.ok ? 'Code resent!' : 'Failed to resend code');
          verifyMsg.classList.remove('hidden');
          verifyMsg.className = 'rounded-xl border px-4 py-3 text-sm font-medium ' + (res.ok ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : 'bg-rose-50 text-rose-700 border-rose-200');
        }
      } catch (err) {
        if (verifyMsg) {
          verifyMsg.textContent = 'Error: ' + err.message;
          verifyMsg.classList.remove('hidden');
          verifyMsg.className = 'rounded-xl border px-4 py-3 text-sm font-medium bg-rose-50 text-rose-700 border-rose-200';
        }
        cooldown = 5;
      } finally {
        startResendCooldown(cooldown);
      }
    });
  }
}

async function checkAuthAndInitialize() {
  if (currentAuthToken) {
    try {
      const res = await fetch('/api/auth/me', {
        headers: { 'Authorization': `Bearer ${currentAuthToken}` }
      });
      if (res.ok) {
        const data = await res.json();
        if (data.ok && data.user) {
          currentUser = data.user;
          updateNavAuthState();
          await checkPendingPayments();
          if (window.location.hash.startsWith('#dashboard') || window.location.hash === '') {
            navigate('dashboard');
          }
          document.documentElement.classList.remove('ks-boot-dash');
          return;
        }
      }
    } catch (e) {}
  }

  updateNavAuthState();
  document.documentElement.classList.remove('ks-boot-dash');
  handleRoute();
}

async function checkPendingPayments() {
  const hash = window.location.hash || '';
  const search = window.location.search || '';
  const queryStr = search ? search.substring(1) : (hash.includes('?') ? hash.split('?')[1] : '');
  if (!queryStr) return;

  const params = new URLSearchParams(queryStr);
  const ref = params.get('ref') || params.get('reference') || params.get('trxref');
  if (!ref || !currentAuthToken) return;

  if (ref.startsWith('web_topup_')) {
    try {
      const res = await fetch(`/api/dashboard/verify-payment?reference=${encodeURIComponent(ref)}`, {
        headers: { 'Authorization': `Bearer ${currentAuthToken}` }
      });
      const data = await res.json();
      if (data.ok) {
        const modalTopup = document.getElementById('modal-topup');
        const statusEl = document.getElementById('topup-status');
        if (modalTopup && statusEl) {
          modalTopup.showModal();
          statusEl.classList.remove('hidden');
          statusEl.className = 'rounded-xl border border-teal-500/30 bg-teal-50 p-4 text-sm font-semibold text-teal-800 dark:bg-teal-500/10 dark:text-teal-300';
          statusEl.innerHTML = `🎉 Payment confirmed! Added ${data.creditsAdded} SMS credits to your wallet.`;
        }
        if (typeof loadDashboardData === 'function') loadDashboardData();
        window.history.replaceState(null, '', window.location.pathname + '#dashboard');
      }
    } catch (e) {
      console.error('Error verifying recharge payment:', e);
    }
  }

  if (ref.startsWith('web_payg_') && window.KebPayg) {
    window.history.replaceState(null, '', window.location.pathname + '#dashboard');
    KebPayg.resume(ref, {
      token: () => currentAuthToken,
      onSent: () => { if (typeof loadDashboardData === 'function') loadDashboardData(); },
      onFailed: () => { if (typeof loadDashboardData === 'function') loadDashboardData(); }
    });
  }

  if (ref.startsWith('sid_fee_')) {
    try {
      const res = await fetch(`/api/dashboard/sender-id/verify-payment?reference=${encodeURIComponent(ref)}`, {
        headers: { 'Authorization': `Bearer ${currentAuthToken}` }
      });
      const data = await res.json();
      if (data.ok) {
        setTimeout(() => {
          const sidTabBtn = document.querySelector('[data-dash-tab="dash-sender-ids"]');
          if (sidTabBtn) sidTabBtn.click();

          const sidFeedback = document.getElementById('dash-sid-feedback');
          if (sidFeedback) {
            sidFeedback.className = 'rounded-xl border border-teal-500/30 bg-teal-50 px-4 py-3 text-sm font-medium text-teal-700 dark:bg-teal-500/10 dark:text-teal-300';
            sidFeedback.textContent = data.message || 'Payment confirmed! Sender ID submitted for review.';
            sidFeedback.classList.remove('hidden');
          }
          if (typeof loadDashboardData === 'function') loadDashboardData();
          window.history.replaceState(null, '', window.location.pathname + '#dashboard');
        }, 500);
      }
    } catch (e) {
      console.error('Error verifying Sender ID fee payment:', e);
    }
  }
}

function updateNavAuthState() {
  const unauthGroup = document.getElementById('nav-unauth-group');
  const authGroup = document.getElementById('nav-auth-group');
  const navBalance = document.getElementById('nav-user-balance');
  const landingNav = document.getElementById('landing-nav-links');
  const navDashboardBtn = document.getElementById('nav-btn-dashboard');

  if (currentUser && currentAuthToken) {
    if (unauthGroup) unauthGroup.classList.add('hidden');
    if (authGroup) authGroup.classList.remove('hidden');
    if (landingNav) {
      landingNav.classList.add('hidden', 'hidden-nav');
      landingNav.style.display = 'none';
    }
    if (navBalance) navBalance.textContent = `${currentUser.balance.toFixed(2)} Cr`;
    if (navDashboardBtn) {
      if (window.location.hash === '#dashboard') {
        navDashboardBtn.classList.add('hidden');
      } else {
        navDashboardBtn.classList.remove('hidden');
      }
    }
  } else {
    if (unauthGroup) unauthGroup.classList.remove('hidden');
    if (authGroup) authGroup.classList.add('hidden');
    if (landingNav && (!window.location.hash || window.location.hash === '#landing' || window.location.hash === '')) {
      landingNav.classList.remove('hidden', 'hidden-nav');
      landingNav.style.display = '';
    } else if (landingNav) {
      landingNav.classList.add('hidden', 'hidden-nav');
      landingNav.style.display = 'none';
    }
  }
}

/* --------------------------------------------------------------------------
   4. DEDICATED SAAS DASHBOARD WORKSPACE CONTROLLER
   -------------------------------------------------------------------------- */
function initDashboardWorkspace() {
  // Synchronized Tab switching (Desktop Sidebar + Mobile Pill Navigation)
  const navItems = document.querySelectorAll('.sidebar-nav-item');
  const mobileTabBtns = document.querySelectorAll('.mobile-dash-tab-btn');
  const workspaceTabs = document.querySelectorAll('.dash-workspace-tab');

  function switchDashTab(targetTab) {
    // Sync sidebar items
    navItems.forEach(item => {
      if (item.getAttribute('data-dash-tab') === targetTab) {
        item.classList.add('active');
      } else {
        item.classList.remove('active');
      }
    });

    // Sync mobile pill tabs
    mobileTabBtns.forEach(btn => {
      if (btn.getAttribute('data-dash-tab') === targetTab) {
        btn.classList.add('active');
      } else {
        btn.classList.remove('active');
      }
    });

    const titles = { 'dash-overview': 'Overview', 'dash-sms-composer': 'Send SMS', 'dash-contacts': 'Contacts & groups', 'dash-scheduled': 'Scheduled messages', 'dash-occasions': 'Birthdays & anniversaries', 'dash-logs': 'Message history', 'dash-sender-ids': 'Sender IDs', 'dash-api-keys': 'API keys' };
    const titleEl = document.getElementById('dash-page-title');
    if (titleEl && titles[targetTab]) titleEl.textContent = titles[targetTab];

    // Show selected workspace tab
    workspaceTabs.forEach(tab => {
      if (tab.id === targetTab) {
        tab.classList.remove('hidden');
      } else {
        tab.classList.add('hidden');
      }
    });
    // Keep the chosen tab visible in the phone tab bar.
    const mBtn = document.querySelector(`.mobile-dash-tab-btn[data-dash-tab="${targetTab}"]`);
    if (mBtn && mBtn.scrollIntoView && window.innerWidth < 768) mBtn.scrollIntoView({ block: 'nearest', inline: 'center' });
    document.dispatchEvent(new CustomEvent('kebsend:tab', { detail: { tab: targetTab } }));
  }
  window.switchDashTab = (tab) => { switchDashTab(tab); window.scrollTo({ top: 0, behavior: 'smooth' }); };

  // Buttons added later (or inside rendered lists) that jump to a tab.
  document.addEventListener('click', (e) => {
    const b = e.target.closest('.ks-go-tab');
    if (!b) return;
    e.preventDefault();
    window.switchDashTab(b.getAttribute('data-go-tab'));
  });

  navItems.forEach(item => {
    item.addEventListener('click', () => {
      switchDashTab(item.getAttribute('data-dash-tab'));
    });
  });

  mobileTabBtns.forEach(btn => {
    btn.addEventListener('click', () => {
      switchDashTab(btn.getAttribute('data-dash-tab'));
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });
  });

  // Top Up Modal triggers
  const modalTopup = document.getElementById('modal-topup');
  const btnDashTopup = document.getElementById('btn-dash-topup');
  const btnSidebarTopup = document.getElementById('btn-sidebar-topup');
  const btnWalletTopup = document.getElementById('btn-wallet-topup');
  const navBalancePill = document.getElementById('nav-user-balance-pill');

  function openTopupModal() {
    renderTopupModal();
    if (modalTopup) modalTopup.showModal();
  }

  if (btnDashTopup) btnDashTopup.addEventListener('click', openTopupModal);
  if (btnSidebarTopup) btnSidebarTopup.addEventListener('click', openTopupModal);
  if (btnWalletTopup) btnWalletTopup.addEventListener('click', openTopupModal);
  if (navBalancePill) navBalancePill.addEventListener('click', openTopupModal);

  // Quick Nav buttons inside cards
  document.querySelectorAll('.quick-nav-tab').forEach(btn => {
    btn.addEventListener('click', () => {
      const target = btn.getAttribute('data-dash-tab');
      if (target) {
        switchDashTab(target);
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }
    });
  });

  // Generate API key Modal
  const btnGenKey = document.getElementById('btn-generate-api-key');
  const modalGenKey = document.getElementById('modal-generate-key');
  const btnConfirmGenKey = document.getElementById('btn-confirm-generate-key');
  const genKeyNameInput = document.getElementById('gen-key-name-input');
  const genKeyStatus = document.getElementById('gen-key-status');

  if (btnGenKey && modalGenKey) {
    btnGenKey.addEventListener('click', () => {
      if (!currentAuthToken) return;
      if (genKeyStatus) {
        genKeyStatus.className = 'hidden rounded-xl px-4 py-3 text-sm';
        genKeyStatus.textContent = '';
      }
      if (genKeyNameInput) {
        genKeyNameInput.value = `Server Key ${new Date().toLocaleDateString()}`;
      }
      modalGenKey.showModal();
    });
  }

  if (btnConfirmGenKey && modalGenKey) {
    btnConfirmGenKey.addEventListener('click', async () => {
      if (!currentAuthToken) return;
      const keyName = genKeyNameInput ? genKeyNameInput.value.trim() : 'Production Server Key';
      if (!keyName) {
        if (genKeyStatus) {
          genKeyStatus.className = 'rounded-xl border border-error/30 bg-error/10 px-4 py-3 text-sm font-medium text-error';
          genKeyStatus.textContent = 'Please enter a name for your API key.';
        }
        return;
      }

      const originalText = btnConfirmGenKey.textContent;
      btnConfirmGenKey.disabled = true;
      btnConfirmGenKey.textContent = 'Generating...';

      try {
        const res = await fetch('/api/dashboard/api-keys', {
          method: 'POST',
          headers: {
            'Authorization': `Bearer ${currentAuthToken}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ name: keyName })
        });
        const data = await res.json();
        if (data.ok) {
          modalGenKey.close();
          loadDashboardData();
        } else {
          if (genKeyStatus) {
            genKeyStatus.className = 'rounded-xl border border-error/30 bg-error/10 px-4 py-3 text-sm font-medium text-error';
            genKeyStatus.textContent = data.message || 'Failed to generate key.';
          }
        }
      } catch (err) {
        if (genKeyStatus) {
          genKeyStatus.className = 'rounded-xl border border-error/30 bg-error/10 px-4 py-3 text-sm font-medium text-error';
          genKeyStatus.textContent = 'Error: ' + err.message;
        }
      } finally {
        btnConfirmGenKey.disabled = false;
        btnConfirmGenKey.textContent = originalText;
      }
    });
  }

  // =========================================================================
  // DASHBOARD BULK SMS COMPOSER & CONTACT BOOK UPLOADER
  // =========================================================================
  const btnSendSms = document.getElementById('btn-dash-send-sms');
  const recipientsInput = document.getElementById('dash-sms-recipients');
  const messageInput = document.getElementById('dash-sms-message');
  const senderIdInput = document.getElementById('dash-sms-sender-id');
  const outputEl = document.getElementById('dash-sms-output');
  const contactDropzone = document.getElementById('contact-dropzone');
  const contactFileInput = document.getElementById('contact-file-input');
  const btnClearRecipients = document.getElementById('btn-clear-recipients');
  const btnDownloadSampleCsv = document.getElementById('btn-download-sample-csv');
  const statValidCount = document.getElementById('stat-valid-count');
  const statDupsCount = document.getElementById('stat-dups-count');
  const statInvalidCount = document.getElementById('stat-invalid-count');
  const dashCharCounter = document.getElementById('dash-char-counter');
  const dashSmsTotalCost = document.getElementById('dash-sms-total-cost');
  const dashComposerBalanceTag = document.getElementById('dash-composer-balance-tag');

  // Phone number normalizer
  function normalizeRecipientPhone(val) {
    if (!val) return null;
    const digits = String(val).replace(/\D/g, '');
    if (/^233\d{9}$/.test(digits)) return digits;
    if (/^0\d{9}$/.test(digits)) return `233${digits.slice(1)}`;
    if (/^\d{9}$/.test(digits)) return `233${digits}`;
    if (digits.length >= 7 && digits.length <= 15) return digits;
    return null;
  }

  // Parse text or CSV content into validated lists
  function parseAndValidateContacts(rawText) {
    if (!rawText || !rawText.trim()) {
      return { valid: [], dups: 0, invalid: 0 };
    }

    const tokens = rawText
      .split(/[\r\n,;|\t]+/)
      .map(t => t.replace(/["']/g, '').trim())
      .filter(t => t.length > 0);

    const valid = [];
    const seen = new Set();
    let dups = 0;
    let invalid = 0;

    tokens.forEach(token => {
      // Ignore header rows like "phone", "mobile", "number", "name"
      if (/^(phone|mobile|number|recipient|contact|tel|msisdn|name)$/i.test(token)) {
        return;
      }
      const normalized = normalizeRecipientPhone(token);
      if (!normalized) {
        invalid++;
      } else if (seen.has(normalized)) {
        dups++;
      } else {
        seen.add(normalized);
        valid.push(normalized);
      }
    });

    return { valid, dups, invalid };
  }

  // Groups ticked in the composer (kept by audience.js).
  function composerGroups() {
    return window.KebAudience ? window.KebAudience.composerSelection() : { ids: [], count: 0 };
  }
  // A {name} message is counted with a typical Ghanaian name in place of the token.
  function sampleText(msg) {
    return String(msg || '').replace(/\{\s*(name)\s*\}/gi, 'Abena Mensah').replace(/\{\s*first_?name\s*\}/gi, 'Abena');
  }
  function smsParts(msg) {
    const t = sampleText(msg);
    if (!t) return 0;
    const uni = /[^\u0000-\u007F]/.test(t);
    return uni ? (t.length <= 70 ? 1 : Math.ceil(t.length / 67)) : (t.length <= 160 ? 1 : Math.ceil(t.length / 153));
  }
  // Credits the composer's send will use (Ghana numbers; the server has the final say).
  function composerCredits() {
    const { valid } = parseAndValidateContacts(recipientsInput ? recipientsInput.value : '');
    const msg = messageInput ? messageInput.value : '';
    if (!msg) return 0;
    return (valid.length + composerGroups().count) * smsParts(msg);
  }

  // Update Composer Live Metrics
  function updateComposerMetrics() {
    const rawRecipients = recipientsInput ? recipientsInput.value : '';
    const rawMsg = messageInput ? messageInput.value : '';

    const { valid, dups, invalid } = parseAndValidateContacts(rawRecipients);

    if (statValidCount) statValidCount.textContent = valid.length.toLocaleString();
    if (statDupsCount) statDupsCount.textContent = dups.toLocaleString();
    if (statInvalidCount) statInvalidCount.textContent = invalid.toLocaleString();

    // GSM-7 vs Unicode check
    const isUnicode = /[^\u0000-\u007F]/.test(rawMsg);
    const msgLen = rawMsg.length;
    const parts = smsParts(rawMsg);
    const grp = composerGroups();
    const people = valid.length + grp.count;
    const totalEl = document.getElementById('composer-audience-total');
    if (totalEl) {
      totalEl.classList.toggle('hidden', grp.ids.length === 0);
      totalEl.innerHTML = `<span class="font-semibold text-navy-900 dark:text-white">${people.toLocaleString()} ${people === 1 ? 'person' : 'people'}</span> in total: ${grp.count.toLocaleString()} from ${grp.ids.length} group${grp.ids.length === 1 ? '' : 's'}${valid.length ? ` + ${valid.length.toLocaleString()} other number${valid.length === 1 ? '' : 's'}` : ''}. Anyone in two places gets it once.`;
    }

    if (dashCharCounter) {
      const typeLabel = isUnicode ? 'Unicode' : 'GSM-7';
      dashCharCounter.textContent = `${msgLen} chars | ${parts} part${parts === 1 ? '' : 's'} (${typeLabel})`;
    }

    const totalCredits = people * (parts || (msgLen > 0 ? 1 : 0));
    if (dashSmsTotalCost) {
      dashSmsTotalCost.textContent = `${totalCredits.toLocaleString()} Credits`;
    }
    const rateEl = document.getElementById('dash-sms-charge-rate');
    if (rateEl) {
      const short = currentUser ? totalCredits - Number(currentUser.balance || 0) : 0;
      const later = window.KebAudience && window.KebAudience.composerWhen() === 'later';
      rateEl.innerHTML = later
        ? (short > 0 ? `<span class="font-semibold text-ember-700 dark:text-ember-300">Top up ${Math.ceil(short).toLocaleString()} credits before it sends.</span><br>Taken when it sends.` : 'Taken when it sends, not now')
        : short > 0
        ? `<span class="font-semibold text-ember-700 dark:text-ember-300">${Math.ceil(short).toLocaleString()} more than your balance.</span><br>You can pay for just this send.`
        : '1 credit per part, per person';
    }
  }

  if (recipientsInput) {
    recipientsInput.addEventListener('input', updateComposerMetrics);
  }
  if (messageInput) {
    messageInput.addEventListener('input', updateComposerMetrics);
  }
  document.addEventListener('kebsend:composer', updateComposerMetrics);
  window.updateComposerMetrics = updateComposerMetrics;

  // Drag and Drop & File Upload handling
  if (contactDropzone && contactFileInput) {
    contactDropzone.addEventListener('click', () => contactFileInput.click());

    contactDropzone.addEventListener('dragover', (e) => {
      e.preventDefault();
      contactDropzone.classList.add('border-blue-500', 'bg-blue-50/50', 'dark:bg-blue-950/30');
    });

    contactDropzone.addEventListener('dragleave', () => {
      contactDropzone.classList.remove('border-blue-500', 'bg-blue-50/50', 'dark:bg-blue-950/30');
    });

    contactDropzone.addEventListener('drop', (e) => {
      e.preventDefault();
      contactDropzone.classList.remove('border-blue-500', 'bg-blue-50/50', 'dark:bg-blue-950/30');
      if (e.dataTransfer.files && e.dataTransfer.files[0]) {
        processContactFile(e.dataTransfer.files[0]);
      }
    });

    contactFileInput.addEventListener('change', (e) => {
      if (e.target.files && e.target.files[0]) {
        processContactFile(e.target.files[0]);
      }
    });
  }

  function processContactFile(file) {
    const reader = new FileReader();
    reader.onload = (e) => {
      const content = e.target.result;
      const { valid } = parseAndValidateContacts(content);
      if (recipientsInput) {
        recipientsInput.value = valid.join(', ');
        updateComposerMetrics();
      }
      if (outputEl) {
        outputEl.textContent = JSON.stringify({
          status: 'file_processed',
          fileName: file.name,
          fileSize: `${(file.size / 1024).toFixed(1)} KB`,
          validContactsLoaded: valid.length
        }, null, 2);
      }
    };
    reader.readAsText(file);
  }

  // Clear recipients
  if (btnClearRecipients) {
    btnClearRecipients.addEventListener('click', () => {
      if (recipientsInput) recipientsInput.value = '';
      if (contactFileInput) contactFileInput.value = '';
      updateComposerMetrics();
    });
  }

  // Download Sample CSV
  if (btnDownloadSampleCsv) {
    btnDownloadSampleCsv.addEventListener('click', (e) => {
      e.preventDefault();
      const csvContent = 'Phone Number,Full Name,Group\n0244123456,Harrison Essua,VIP Clients\n0501234567,Akosua Mensah,Retail\n233277889900,Kwadwo Antwi,Wholesale\n';
      const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.setAttribute('href', url);
      link.setAttribute('download', 'kebsend_contacts_sample.csv');
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
    });
  }

  // Send Bulk SMS Execution
  if (btnSendSms) {
    btnSendSms.addEventListener('click', async () => {
      if (!currentAuthToken) return;
      const rawRecipients = recipientsInput ? recipientsInput.value.trim() : '';
      const message = messageInput ? messageInput.value.trim() : '';
      const senderId = senderIdInput ? senderIdInput.value.trim() : '';
      if (!senderId) {
        alert('You need an approved sender ID before you can send. Register one under Sender IDs.');
        return;
      }

      const { valid } = parseAndValidateContacts(rawRecipients);
      const grp = composerGroups();

      if (valid.length === 0 && grp.ids.length === 0) {
        alert('Pick a group, or enter or upload at least one valid phone number.');
        return;
      }
      if (!message) {
        alert('Please enter your SMS message text.');
        return;
      }

      // Schedule for later instead of sending now.
      if (window.KebAudience && window.KebAudience.composerWhen() === 'later') {
        const done = await window.KebAudience.scheduleFromComposer({ to: valid.join(', '), groupIds: grp.ids, message, senderId, button: btnSendSms, output: outputEl });
        if (done) {
          if (recipientsInput) recipientsInput.value = '';
          if (messageInput) messageInput.value = '';
          updateComposerMetrics();
        }
        return;
      }
      const people = valid.length + grp.count;

      const costText = (document.getElementById('dash-sms-total-cost') || {}).textContent || '';
      // Short of credits? Skip this prompt: the pay-as-you-go box that follows shows the price.
      const shortOfCredits = currentUser && composerCredits() > Number(currentUser.balance || 0);
      if (!shortOfCredits && !confirm(`Send this message to ${grp.ids.length ? 'about ' : ''}${people} ${people === 1 ? 'person' : 'people'} from ${senderId}?${costText ? `\n\nCost: ${grp.ids.length ? 'about ' : ''}${costText}` : ''}`)) return;

      const originalBtnText = btnSendSms.textContent;
      btnSendSms.disabled = true;
      btnSendSms.textContent = `Sending to ${people} ${people === 1 ? 'person' : 'people'}...`;
      if (outputEl) outputEl.textContent = 'Sending your messages...';

      try {
        const res = await fetch('/api/dashboard/send-sms', {
          method: 'POST',
          headers: {
            'Authorization': `Bearer ${currentAuthToken}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ to: valid.join(', '), groupIds: grp.ids, message, senderId })
        });
        const data = await res.json();
        if (outputEl) outputEl.textContent = JSON.stringify(data.ok ? { ok: true, message: data.message, units_debited: data.units_debited, remaining_balance: data.remaining_balance } : data, null, 2);
        if (data.ok) {
          loadDashboardData();
        } else if (data.payg && window.KebPayg) {
          // Not enough credits: pay for just this send.
          const payload = { to: valid.join(', '), groupIds: grp.ids, message, senderId };
          KebPayg.open({
            quote: data.payg,
            token: () => currentAuthToken,
            checkout: async () => {
              const r = await fetch('/api/dashboard/payg/sms', {
                method: 'POST',
                headers: { 'Authorization': `Bearer ${currentAuthToken}`, 'Content-Type': 'application/json' },
                body: JSON.stringify(payload)
              });
              const d = await r.json();
              if (!r.ok || !d.ok) throw new Error(d.message || 'Could not open checkout.');
              return d;
            },
            onSent: order => {
              if (outputEl) outputEl.textContent = JSON.stringify({ ok: true, message: `Paid and sent to ${order.result.recipients} ${order.result.recipients === 1 ? 'person' : 'people'}.`, units_debited: order.result.units, remaining_balance: order.result.remainingBalance }, null, 2);
              loadDashboardData();
            },
            onFailed: () => loadDashboardData(),
            onPackages: openTopupModal
          });
        }
      } catch (err) {
        if (outputEl) outputEl.textContent = JSON.stringify({ error: err.message }, null, 2);
      } finally {
        btnSendSms.disabled = false;
        btnSendSms.textContent = originalBtnText;
      }
    });
  }

  // Sender ID request with fee payment (Wallet or Paystack)
  const btnReqSid = document.getElementById('btn-dash-request-sid');
  const sidInput = document.getElementById('dash-new-sid');
  const sidPurpose = document.getElementById('dash-new-sid-purpose');
  const sidFeedback = document.getElementById('dash-sid-feedback');

  if (btnReqSid) {
    btnReqSid.addEventListener('click', async () => {
      if (!currentAuthToken) return;
      const sid = sidInput.value.trim().toUpperCase();
      const purpose = sidPurpose.value.trim();

      if (!sid || !/^[A-Za-z0-9]{3,11}$/.test(sid) || /^\d+$/.test(sid)) {
        if (sidFeedback) {
          sidFeedback.className = 'rounded-xl border border-error/30 bg-error/10 px-4 py-3 text-sm font-medium text-error';
          sidFeedback.textContent = 'Sender ID must be 3-11 letters or numbers (no emoji, spaces or symbols).';
          sidFeedback.classList.remove('hidden');
        }
        return;
      }

      // Check selected payment method
      // Sender ID fees are always paid with real money on Paystack, never SMS credits.
      const chosenMethod = 'paystack';

      const origText = btnReqSid.textContent;
      btnReqSid.disabled = true;
      btnReqSid.textContent = 'Submitting...';

      try {
        const res = await fetch('/api/dashboard/sender-id', {
          method: 'POST',
          headers: {
            'Authorization': `Bearer ${currentAuthToken}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ senderId: sid, purpose, paymentMethod: chosenMethod })
        });
        const data = await res.json();

        if (data.ok) {
          if (data.paymentRequired && data.checkout_url) {
            if (sidFeedback) {
              sidFeedback.className = 'rounded-xl border border-blue-500/30 bg-blue-50 px-4 py-3 text-sm font-medium text-blue-700 dark:bg-blue-500/10 dark:text-blue-200';
              sidFeedback.innerHTML = `Checkout opened in new window. <a href="${data.checkout_url}" target="_blank" class="font-bold underline text-ember-600">Click here if it didn't open</a><div class="mt-2 flex items-center gap-2 text-ink dark:text-slate-300"><span class="loading loading-spinner loading-xs text-ember-600"></span> Waiting for payment confirmation...</div>`;
              sidFeedback.classList.remove('hidden');
            }

            const payWindow = window.open(data.checkout_url, '_blank');

            // Live polling every 3 seconds for Sender ID payment
            let pollCount = 0;
            const pollTimer = setInterval(async () => {
              pollCount++;
              if (pollCount > 100) {
                clearInterval(pollTimer);
                btnReqSid.disabled = false;
                btnReqSid.textContent = origText;
                return;
              }
              try {
                const vRes = await fetch(`/api/dashboard/sender-id/verify-payment?reference=${encodeURIComponent(data.reference)}`, {
                  headers: { 'Authorization': `Bearer ${currentAuthToken}` }
                });
                const vData = await vRes.json();
                if (vData.ok) {
                  clearInterval(pollTimer);
                  if (payWindow && !payWindow.closed) {
                    try { payWindow.close(); } catch (e) {}
                  }
                  if (sidFeedback) {
                    sidFeedback.className = 'rounded-xl border border-teal-500/30 bg-teal-50 px-4 py-3 text-sm font-medium text-teal-700 dark:bg-teal-500/10 dark:text-teal-300';
                    sidFeedback.textContent = vData.message || `🎉 Payment confirmed! Sender ID "${sid}" submitted for review.`;
                    sidFeedback.classList.remove('hidden');
                  }
                  sidInput.value = '';
                  sidPurpose.value = '';
                  btnReqSid.disabled = false;
                  btnReqSid.textContent = origText;
                  if (typeof loadDashboardData === 'function') loadDashboardData();
                }
              } catch (e) {}
            }, 3000);
            return;
          }

          if (sidFeedback) {
            sidFeedback.className = 'rounded-xl border border-teal-500/30 bg-teal-50 px-4 py-3 text-sm font-medium text-teal-700 dark:bg-teal-500/10 dark:text-teal-300';
            sidFeedback.textContent = data.message || `Sender ID "${sid}" submitted for review.`;
            sidFeedback.classList.remove('hidden');
          }
          sidInput.value = '';
          sidPurpose.value = '';
          loadDashboardData();
        } else {
          if (sidFeedback) {
            sidFeedback.className = 'rounded-xl border border-error/30 bg-error/10 px-4 py-3 text-sm font-medium text-error';
            sidFeedback.textContent = data.message || 'Payment or submission failed.';
            sidFeedback.classList.remove('hidden');
          }
        }
      } catch (err) {
        if (sidFeedback) {
          sidFeedback.className = 'rounded-xl border border-error/30 bg-error/10 px-4 py-3 text-sm font-medium text-error';
          sidFeedback.textContent = 'Error: ' + err.message;
          sidFeedback.classList.remove('hidden');
        }
      } finally {
        btnReqSid.disabled = false;
        btnReqSid.innerHTML = 'Request (<span id="dash-sid-fee-btn">free</span>)';
      }
    });
  }

  // Refresh logs button
  const btnRefreshLogs = document.getElementById('btn-refresh-logs');
  if (btnRefreshLogs) btnRefreshLogs.addEventListener('click', loadDashboardData);
}

async function loadDashboardData() {
  if (!currentAuthToken) return;

  try {
    const res = await fetch('/api/dashboard/overview', {
      headers: { 'Authorization': `Bearer ${currentAuthToken}` }
    });
    if (!res.ok) return;
    const data = await res.json();
    if (!data.ok) return;

    currentUser = data.user;
    updateNavAuthState();

    // Top greeting & balance displays
    const firstName = currentUser.name.split(' ')[0];
    const greetingEl = document.getElementById('dash-greeting-name');
    if (greetingEl) greetingEl.textContent = firstName;
    const mobileGreetingEl = document.getElementById('dash-mobile-greeting-name');
    if (mobileGreetingEl) mobileGreetingEl.textContent = firstName;
    const userEmailEl = document.getElementById('dash-user-email');
    if (userEmailEl) userEmailEl.textContent = currentUser.email;
    const mobileUserEmailEl = document.getElementById('dash-mobile-user-email');
    if (mobileUserEmailEl) mobileUserEmailEl.textContent = currentUser.email;

    const sideBal = document.getElementById('sidebar-balance');
    if (sideBal) sideBal.textContent = `${currentUser.balance.toFixed(2)} Credits`;
    const cardBal = document.getElementById('card-balance');
    if (cardBal) cardBal.innerHTML = `${Number(currentUser.balance).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} <span class="text-sm font-medium text-ink dark:text-slate-400">Credits</span>`;
    const composerBalEl = document.getElementById('dash-composer-balance-tag');
    if (composerBalEl) composerBalEl.textContent = `Balance: ${currentUser.balance.toFixed(2)} Credits`;
    const composerMsg = document.getElementById('dash-sms-message');
    if (composerMsg) composerMsg.dispatchEvent(new Event('input')); // refresh the cost note against the new balance
    const sidBalEl = document.getElementById('sid-wallet-balance');
    if (sidBalEl) sidBalEl.textContent = `₵${currentUser.balance.toFixed(2)}`;
    const paygNote = document.getElementById('dash-payg-note');
    if (paygNote && data.paygSmsGHS) paygNote.textContent = `No package? Just send, and pay for that one send at the same GH₵ ${Number(data.paygSmsGHS).toFixed(2)} per SMS. Sending through the API needs a package.`;
    if (data.customSenderIdFeeGHS !== undefined) {
      currentCustomSenderIdFee = Number(data.customSenderIdFeeGHS);
      const feeBadge = document.getElementById('dash-sid-fee-badge');
      if (feeBadge) feeBadge.textContent = currentCustomSenderIdFee > 0 ? `₵${currentCustomSenderIdFee.toFixed(2)}` : 'Free';
      const feeBtn = document.getElementById('dash-sid-fee-btn');
      if (feeBtn) feeBtn.textContent = currentCustomSenderIdFee > 0 ? `₵${currentCustomSenderIdFee.toFixed(2)}` : 'free';
    }
    document.getElementById('card-api-keys-count').textContent = data.apiKeys.length;
    document.getElementById('card-sender-ids-count').textContent = (currentUser.senderIds || []).length;

    // Render API Keys List
    const keysContainer = document.getElementById('dash-api-keys-list');
    if (keysContainer) {
      if (data.apiKeys.length === 0) {
        keysContainer.innerHTML = '<div class="rounded-xl bg-cream-100 px-4 py-6 text-center text-sm text-ink dark:bg-night-900 dark:text-slate-400">No API keys yet. Click <b>+ New API key</b> to create one.</div>';
      } else {
        keysContainer.innerHTML = data.apiKeys.map(k => `
          <div class="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-cream-100 p-4 dark:bg-night-900">
            <div>
              <div class="font-bold text-navy-900 dark:text-white">${escapeHtml(k.name)}</div>
              <div class="mt-1 break-all font-mono text-xs text-blue-600 dark:text-blue-300">${k.key}</div>
              <div class="mt-0.5 text-xs text-ink dark:text-slate-400">Created: ${new Date(k.createdAt).toLocaleDateString()}</div>
            </div>
            <div class="flex items-center gap-2">
              <button class="ks-btn-ghost btn-sm copy-direct-btn" data-key="${k.key}">
                Copy Key
              </button>
              <button class="btn btn-sm btn-ghost font-semibold text-error hover:bg-error/10 revoke-key-btn" data-id="${k._id || k.id}">
                Revoke
              </button>
            </div>
          </div>
        `).join('');

        keysContainer.querySelectorAll('.copy-direct-btn').forEach(btn => {
          btn.addEventListener('click', () => {
            navigator.clipboard.writeText(btn.getAttribute('data-key'));
            btn.textContent = 'Copied!';
            setTimeout(() => btn.textContent = 'Copy Key', 1500);
          });
        });

        keysContainer.querySelectorAll('.revoke-key-btn').forEach(btn => {
          btn.addEventListener('click', async () => {
            if (!confirm('Are you sure you want to revoke this API key?')) return;
            const keyId = btn.getAttribute('data-id');
            await fetch(`/api/dashboard/api-keys/${keyId}`, {
              method: 'DELETE',
              headers: { 'Authorization': `Bearer ${currentAuthToken}` }
            });
            loadDashboardData();
          });
        });
      }
    }

    // Render Sender IDs dropdown, active badges, and request history table
    const sidDropdown = document.getElementById('dash-sms-sender-id');
    const sidBadges = document.getElementById('dash-active-sender-ids');
    const mySenderIds = currentUser.senderIds || [];
    if (sidDropdown) {
      sidDropdown.innerHTML = mySenderIds.length
        ? mySenderIds.map(s => `<option value="${escapeHtml(s)}">${escapeHtml(s)}</option>`).join('')
        : '<option value="" disabled selected>No approved sender ID yet</option>';
    }
    if (sidBadges && mySenderIds.length === 0) {
      sidBadges.innerHTML = '<span class="text-sm text-ink dark:text-slate-400">None yet. Register a sender ID below to start sending.</span>';
    } else if (sidBadges) {
      sidBadges.innerHTML = mySenderIds.map(s => `
        <span class="inline-flex items-center gap-1.5 rounded-full bg-teal-50 px-3 py-1.5 text-sm font-bold text-teal-700 dark:bg-teal-500/10 dark:text-teal-300">
          <span class="h-1.5 w-1.5 rounded-full bg-teal-500"></span>${escapeHtml(s)}
        </span>
      `).join('');
    }

    const sidRequestsTable = document.getElementById('dash-sid-requests-table');
    if (sidRequestsTable) {
      const requests = data.senderIdRequests || [];
      if (requests.length === 0) {
        sidRequestsTable.innerHTML = '<tr><td colspan="5" class="py-6 text-center text-ink">No requests yet.</td></tr>';
      } else {
        sidRequestsTable.innerHTML = requests.map(req => {
          let statusBadge = '';
          const reviewedOn = req.reviewedAt ? new Date(req.reviewedAt).toLocaleDateString() : '';
          if (req.status === 'approved') {
            statusBadge = '<span class="badge badge-success badge-sm font-semibold">Approved</span>' +
              (reviewedOn ? `<div class="mt-1 text-xs text-ink dark:text-slate-400">Active since ${escapeHtml(reviewedOn)}</div>` : '');
          } else if (req.status === 'rejected') {
            statusBadge = '<span class="badge badge-error badge-sm font-semibold">Rejected</span>' +
              `<div class="mt-1 text-xs text-ink dark:text-slate-400">${reviewedOn ? escapeHtml(reviewedOn) + ' · ' : ''}You can request another name for free</div>`;
          } else {
            statusBadge = '<span class="badge badge-warning badge-sm font-semibold">Pending</span>' +
              '<div class="mt-1 text-xs text-ink dark:text-slate-400">Under review</div>';
          }

          const feeFormatted = (req.paymentMethod === 'free_retry' || req.paymentMethod === 'free' || !(Number(req.feeAmountGHS) > 0))
            ? 'Free'
            : `₵${Number(req.feeAmountGHS || 0).toFixed(2)} (${req.paymentMethod === 'paystack' ? 'Paystack' : req.paymentMethod === 'admin' ? 'Added by KebSEND' : 'Wallet'})`;

          return `
            <tr class="hover:bg-cream-50 dark:hover:bg-white/5">
              <td class="text-ink">${new Date(req.createdAt).toLocaleDateString()}</td>
              <td class="font-bold">${escapeHtml(req.senderId)}</td>
              <td class="text-ink dark:text-slate-400">${escapeHtml(req.purpose || 'Business Broadcast')}</td>
              <td>${feeFormatted}</td>
              <td>${statusBadge}</td>
            </tr>
          `;
        }).join('');
      }
    }

    // Overview: KPIs, chart, sender IDs, recent messages
    dashStats = Array.isArray(data.stats) ? data.stats : [];
    renderOverviewStats();
    renderOverviewSenderIds(currentUser.senderIds || [], data.senderIdRequests || []);
    renderOverviewRecent(data.logs || []);

    // Render Message Logs Table
    const logsBody = document.getElementById('dash-logs-table-body');
    if (logsBody) {
      if (!data.logs || data.logs.length === 0) {
        logsBody.innerHTML = '<tr><td colspan="6" class="py-6 text-center text-ink">No messages sent yet.</td></tr>';
      } else {
        logsBody.innerHTML = data.logs.map(log => `
          <tr class="hover:bg-cream-50 dark:hover:bg-white/5">
            <td>${new Date(log.createdAt).toLocaleString()}</td>
            <td class="whitespace-nowrap">${recipientsCell(log.recipients)}</td>
            <td class="font-semibold">${escapeHtml(log.senderId || 'TXTORA')}</td>
            <td class="max-w-xs truncate">${sourceTag(log.source)}${escapeHtml(log.message)}</td>
            <td class="font-semibold tabular-nums">-${log.unitsDebited}</td>
            <td><span class="ks-pill-ok">${escapeHtml(sentLabel(log.status))}</span></td>
          </tr>
        `).join('');
      }
    }

    // Render Dashboard Recharge Plans Grid
    const dashPlansGrid = document.getElementById('dash-plans-grid');
    if (dashPlansGrid) {
      const plans = [
        { id: 1, priceGHS: 20, credits: 400, tag: 'Starter' },
        { id: 2, priceGHS: 50, credits: 1000, tag: 'Basic' },
        { id: 3, priceGHS: 100, credits: 2000, tag: 'Growth', popular: true },
        { id: 4, priceGHS: 200, credits: 4000, tag: 'Pro' },
        { id: 5, priceGHS: 500, credits: 10000, tag: 'Business' },
        { id: 6, priceGHS: 1000, credits: 20000, tag: 'Scale' }
      ];

      dashPlansGrid.innerHTML = plans.map(p => `
        <div class="relative flex flex-col justify-between rounded-xl border p-4 ${p.popular ? 'border-ember-500 ring-1 ring-ember-500' : ''}" style="${p.popular ? '' : 'border-color:var(--ks-border)'}">
        ${p.popular ? '<span class="absolute -top-2.5 left-3 rounded-full bg-ember-500 px-2 py-0.5 text-[10px] font-semibold text-white dark:text-night-950 dark:bg-ember-400">Most picked</span>' : ''}
          <div>
            <div class="text-[12.5px] font-medium text-ink dark:text-slate-400">${p.tag}</div>
            <div class="mt-1 text-xl font-semibold tracking-tight text-navy-900 dark:text-white">GH₵ ${p.priceGHS.toLocaleString()}</div>
            <div class="mt-0.5 text-[13px] text-ink dark:text-slate-400">${p.credits.toLocaleString()} credits</div>
          </div>
          <button class="btn btn-sm btn-block mt-3 ${p.popular ? 'ks-btn-primary' : 'ks-btn-ghost'} pay-dash-plan-btn" data-plan="${p.id}">
            Buy
          </button>
        </div>
      `).join('');

      dashPlansGrid.querySelectorAll('.pay-dash-plan-btn').forEach(btn => {
        btn.addEventListener('click', () => {
          const planId = btn.getAttribute('data-plan');
          triggerPaystackRecharge(planId);
        });
      });
    }

  } catch (err) {
    console.error('Error loading dashboard data:', err);
  }
}

/* --------------------------------------------------------------------------
   DASHBOARD OVERVIEW (Graphite): KPIs, bar chart, sender IDs, recent messages
   -------------------------------------------------------------------------- */
let dashStats = [];
let dashRange = 30;
const SMS_RATE_GHS = 0.05;

function sentLabel(status) {
  const s = String(status || '').toLowerCase();
  if (s === 'partial') return 'Partly sent';
  return (!s || s === 'success' || s === 'sent') ? 'Sent' : status;
}
const SOURCE_LABELS = { schedule: 'Scheduled', birthday: 'Birthday wish', anniversary: 'Anniversary wish' };
function sourceTag(source) {
  const label = SOURCE_LABELS[source];
  return label ? `<span class="mr-1.5 rounded border px-1 py-px text-[11px] font-semibold text-ink dark:text-slate-400" style="border-color:var(--ks-border)">${label}</span>` : '';
}
function recipientsCell(list) {
  const arr = Array.isArray(list) ? list : [list];
  return arr.length > 3 ? `${arr.slice(0, 2).join(', ')} <span class="text-ink dark:text-slate-400">+${(arr.length - 2).toLocaleString()} more</span>` : arr.join(', ');
}

function dashDaySeries(days) {
  const byDate = new Map(dashStats.map(r => [r.date, r]));
  const out = [];
  const today = new Date();
  today.setUTCHours(0, 0, 0, 0);
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(today.getTime() - i * 86400000);
    const key = d.toISOString().slice(0, 10);
    const r = byDate.get(key);
    out.push({ date: d, recipients: r ? r.recipients : 0, units: r ? r.units : 0, sends: r ? r.sends : 0 });
  }
  return out;
}

function renderOverviewStats() {
  const series = dashDaySeries(dashRange);
  const fmt = n => Number(n).toLocaleString('en-US');
  const sent = series.reduce((a, r) => a + r.recipients, 0);
  const units = series.reduce((a, r) => a + r.units, 0);
  const sends = series.reduce((a, r) => a + r.sends, 0);
  const label = `Last ${dashRange} days`;
  const set = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
  set('kpi-sent', fmt(sent));
  set('kpi-sent-sub', `${label} · ${fmt(sends)} ${sends === 1 ? 'send' : 'sends'}`);
  set('kpi-units', fmt(units));
  set('kpi-spend', `GH₵ ${(units * SMS_RATE_GHS).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
  set('dash-chart-sub', `SMS per day, last ${dashRange} days`);
  document.querySelectorAll('#dash-overview .ks-seg button').forEach(b => b.setAttribute('aria-pressed', String(Number(b.dataset.range) === dashRange)));

  const box = document.getElementById('dash-chart');
  if (!box) return;
  const max = Math.max(...series.map(r => r.recipients), 0);
  if (max === 0) {
    box.innerHTML = '<div class="grid h-full place-items-center rounded-lg border border-dashed text-center text-sm text-ink dark:text-slate-400" style="border-color:var(--ks-border)"><div>No messages in this period yet.<br><button class="quick-nav-tab-inline mt-2 font-semibold text-ember-600 dark:text-ember-400">Send your first SMS →</button></div></div>';
    const b = box.querySelector('.quick-nav-tab-inline');
    if (b) b.addEventListener('click', () => { const t = document.querySelector('.sidebar-nav-item[data-dash-tab="dash-sms-composer"]'); if (t) t.click(); });
    return;
  }
  const niceStep = v => { const p = Math.pow(10, Math.floor(Math.log10(v))); const m = v / p; return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 5 ? 5 : 10) * p; };
  const step = niceStep(max / 4);
  const top = Math.ceil(max / step) * step;
  const W = 600, H = 180, n = series.length, gap = n > 45 ? 1 : 3, bw = W / n;
  const dark = document.documentElement.getAttribute('data-theme') === 'dark';
  const gridC = dark ? '#1F1F23' : '#EFEFF1';
  const barC = dark ? '#FF7A1A' : '#F25C05';
  let grid = '', labels = '', bars = '';
  for (let v = 0; v <= top; v += step) {
    const y = H - (v / top) * H;
    grid += `<line x1="0" x2="${W}" y1="${y.toFixed(1)}" y2="${y.toFixed(1)}" stroke="${gridC}" stroke-width="1" vector-effect="non-scaling-stroke"/>`;
    labels += `<div class="absolute left-0 -translate-y-1/2 text-[11px] text-ink dark:text-slate-500" style="top:${(y / H * 100).toFixed(2)}%">${v >= 1000 ? (v / 1000).toLocaleString('en-US') + 'k' : v}</div>`;
  }
  series.forEach((r, i) => {
    const h = (r.recipients / top) * H;
    const tip = `${r.date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' })}: ${r.recipients.toLocaleString('en-US')} SMS, ${r.units.toLocaleString('en-US')} credits`;
    bars += `<rect class="ks-bar" x="${(i * bw + gap / 2).toFixed(2)}" y="${(H - h).toFixed(2)}" width="${Math.max(bw - gap, 1).toFixed(2)}" height="${Math.max(h, r.recipients ? 1 : 0).toFixed(2)}" rx="2" fill="${barC}"><title>${tip}</title></rect>`;
  });
  const ticks = [0, Math.floor((n - 1) / 2), n - 1].map(i => series[i].date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' }));
  box.innerHTML = `<div class="flex h-full gap-2"><div class="relative w-8 shrink-0" style="height:calc(100% - 22px)">${labels}</div><div class="flex min-w-0 flex-1 flex-col"><svg class="w-full flex-1" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="SMS sent per day, last ${dashRange} days. Highest day: ${max.toLocaleString('en-US')}.">${grid}${bars}</svg><div class="mt-1.5 flex justify-between text-[11px] text-ink dark:text-slate-500"><span>${ticks[0]}</span><span>${ticks[1]}</span><span>${ticks[2]}</span></div></div></div>`;
}

function renderOverviewSenderIds(approved, requests) {
  const box = document.getElementById('dash-ov-sids');
  if (!box) return;
  const rows = [];
  const seen = new Set();
  approved.forEach(id => { seen.add(String(id).toUpperCase()); rows.push({ id, note: 'Ready to use', status: 'Approved', cls: 'ks-pill-ok' }); });
  requests.filter(r => r.status === 'pending' && !seen.has(String(r.senderId).toUpperCase())).forEach(r => rows.push({ id: r.senderId, note: r.purpose || 'Waiting for review', status: 'In review', cls: 'ks-pill-wait' }));
  if (rows.length === 0) {
    box.innerHTML = '<div class="py-3 text-[13px] text-ink dark:text-slate-400">No sender ID yet. Messages go out as <b class="font-mono text-navy-900 dark:text-white">TXTORA</b> until yours is approved.</div>';
    return;
  }
  box.innerHTML = rows.slice(0, 4).map(r => `
    <div class="flex items-center gap-3 py-2.5" style="border-color:var(--ks-border)">
      <span class="grid h-8 w-8 shrink-0 place-items-center rounded-lg border text-ink" style="border-color:var(--ks-border);background:var(--ks-bg)"><svg class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="M7 10h10M7 14h6"/></svg></span>
      <div class="min-w-0 flex-1 leading-tight"><div class="truncate font-mono text-[13px] font-semibold text-navy-900 dark:text-white">${escapeHtml(r.id)}</div><div class="truncate text-xs text-ink dark:text-slate-400">${escapeHtml(r.note)}</div></div>
      <span class="${r.cls}">${r.status}</span>
    </div>`).join('');
}

function renderOverviewRecent(logs) {
  const body = document.getElementById('dash-ov-recent');
  if (!body) return;
  if (!logs.length) {
    body.innerHTML = '<tr><td colspan="6" class="py-8 text-center text-ink dark:text-slate-400">No messages sent yet.</td></tr>';
    return;
  }
  body.innerHTML = logs.slice(0, 6).map(l => {
    const n = Array.isArray(l.recipients) ? l.recipients.length : 1;
    const when = new Date(l.createdAt).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
    return `<tr>
      <td class="max-w-[320px]"><div class="truncate font-medium">${sourceTag(l.source)}${escapeHtml(l.message || '')}</div></td>
      <td class="font-mono text-[12.5px]">${escapeHtml(l.senderId || 'TXTORA')}</td>
      <td class="text-right tabular-nums">${n.toLocaleString('en-US')}</td>
      <td class="text-right tabular-nums">${Number(l.unitsDebited || 0).toLocaleString('en-US')}</td>
      <td class="whitespace-nowrap text-ink dark:text-slate-400">${when}</td>
      <td><span class="ks-pill-ok">${escapeHtml(sentLabel(l.status))}</span></td>
    </tr>`;
  }).join('');
}

document.addEventListener('click', (e) => {
  const b = e.target.closest('#dash-overview .ks-seg button');
  if (!b) return;
  dashRange = Number(b.dataset.range) || 30;
  renderOverviewStats();
});

/* --------------------------------------------------------------------------
   5. PAYSTACK TOP-UP MODAL & TRANSACTION HANDLER
   -------------------------------------------------------------------------- */
function renderTopupModal() {
  const container = document.getElementById('topup-plans-container');
  if (!container) return;

  const plans = [
    { id: 1, priceGHS: 20, credits: 400, tag: 'Starter' },
    { id: 2, priceGHS: 50, credits: 1000, tag: 'Basic' },
    { id: 3, priceGHS: 100, credits: 2000, tag: 'Growth', popular: true },
    { id: 4, priceGHS: 200, credits: 4000, tag: 'Pro' },
    { id: 5, priceGHS: 500, credits: 10000, tag: 'Business' },
    { id: 6, priceGHS: 1000, credits: 20000, tag: 'Scale' }
  ];

  container.innerHTML = plans.map(p => `
    <div class="relative flex flex-col justify-between rounded-xl border-2 p-4 ${p.popular ? 'border-ember-500 bg-ember-50/60 dark:bg-ember-500/10' : 'border-transparent bg-cream-100 dark:bg-night-900'}">
        ${p.popular ? '<span class="absolute -top-2.5 left-3 rounded-full bg-ember-500 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-white">Popular</span>' : ''}
      <div>
        <div class="text-xs font-bold uppercase tracking-wider text-ink dark:text-slate-400">${p.tag}</div>
        <div class="mt-0.5 text-xl font-black text-navy-900 dark:text-white">GH₵ ${p.priceGHS}</div>
        <div class="mt-1 text-sm font-bold text-teal-600 dark:text-teal-400">${p.credits.toLocaleString()} credits</div>
      </div>
      <button class="btn btn-sm btn-block mt-3 ${p.popular ? 'ks-btn-primary' : 'ks-btn-navy'} pay-modal-btn" data-plan="${p.id}">
        Pay GH₵ ${p.priceGHS}
      </button>
    </div>
  `).join('');

  container.querySelectorAll('.pay-modal-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const planId = btn.getAttribute('data-plan');
      triggerPaystackRecharge(planId);
    });
  });
}

async function triggerPaystackRecharge(planId) {
  if (!currentAuthToken) {
    navigate('register');
    return;
  }

  const modalTopup = document.getElementById('modal-topup');
  if (modalTopup && !modalTopup.open) modalTopup.showModal();

  const statusEl = document.getElementById('topup-status');
  statusEl.classList.remove('hidden');
  statusEl.textContent = 'Opening secure checkout...';

  try {
    const res = await fetch('/api/dashboard/recharge', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${currentAuthToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ planId })
    });
    const data = await res.json();
    if (data.ok && data.checkout_url) {
      statusEl.innerHTML = `Checkout opened in new window. <a href="${data.checkout_url}" target="_blank" class="font-bold text-ember-600 underline">Click here if it didn't open</a><div class="mt-2 flex items-center gap-2 text-ink dark:text-slate-300"><span class="loading loading-spinner loading-xs text-ember-600"></span> Waiting for payment confirmation...</div>`;
      
      const payWindow = window.open(data.checkout_url, '_blank');

      let pollCount = 0;
      const pollTimer = setInterval(async () => {
        pollCount++;
        if (pollCount > 100) {
          clearInterval(pollTimer);
          return;
        }
        try {
          const vRes = await fetch(`/api/dashboard/verify-payment?reference=${encodeURIComponent(data.reference)}`, {
            headers: { 'Authorization': `Bearer ${currentAuthToken}` }
          });
          const vData = await vRes.json();
          if (vData.ok) {
            clearInterval(pollTimer);
            if (payWindow && !payWindow.closed) {
              try { payWindow.close(); } catch (e) {}
            }
            statusEl.className = 'rounded-xl border border-teal-500/30 bg-teal-50 p-4 text-sm font-semibold text-teal-800 dark:bg-teal-500/10 dark:text-teal-300';
            statusEl.innerHTML = `🎉 Payment confirmed! Added ${vData.creditsAdded} SMS credits to your wallet.`;
            if (typeof loadDashboardData === 'function') loadDashboardData();
            setTimeout(() => {
              if (modalTopup && modalTopup.open) modalTopup.close();
            }, 3500);
          }
        } catch (e) {}
      }, 3000);
    }
  } catch (err) {
    statusEl.textContent = 'Error: ' + err.message;
  }
}

/* --------------------------------------------------------------------------
   6. PUBLIC PRICING CALCULATOR & PLANS
   -------------------------------------------------------------------------- */
function initPricingCalculator() {
  const volumeSlider = document.getElementById('calc-volume-slider');
  const volumeInput = document.getElementById('calc-volume-input');
  const destTypeSelect = document.getElementById('calc-dest-type');
  const messageInput = document.getElementById('calc-message-input');

  const charCountEl = document.getElementById('calc-char-count');
  const encodingTypeEl = document.getElementById('calc-encoding-type');
  const segmentsCountEl = document.getElementById('calc-segments-count');
  const ratePerSmsEl = document.getElementById('calc-rate-per-sms');
  const totalCostEl = document.getElementById('calc-total-cost');
  const unitCreditsEl = document.getElementById('calc-unit-credits');

  if (!volumeSlider || !messageInput) return;

  function calculateSegments(text) {
    const isGsm = !/[^\u0000-\u007F]/.test(text);
    const len = text.length;
    if (len === 0) return { segments: 1, isGsm: true };
    if (isGsm) {
      return { segments: len <= 160 ? 1 : Math.ceil(len / 153), isGsm: true };
    }
    return { segments: len <= 70 ? 1 : Math.ceil(len / 67), isGsm: false };
  }

  function updatePricing() {
    const volume = parseInt(volumeSlider.value, 10) || 100;
    volumeInput.value = volume;

    const message = messageInput.value;
    const { segments, isGsm } = calculateSegments(message);

    const isLocal = destTypeSelect.value === 'local';
    const rate = isLocal ? 0.05 : 0.08;

    const totalCost = (volume * segments * rate).toFixed(2);
    const totalCredits = volume * segments * (isLocal ? 1 : 1.6);

    charCountEl.textContent = `${message.length} characters`;
    encodingTypeEl.textContent = isGsm ? 'GSM-7 (Standard)' : 'Unicode (Emoji/Special)';
    encodingTypeEl.className = isGsm
      ? 'badge badge-sm badge-outline text-blue-600 border-blue-600 font-mono'
      : 'badge badge-sm badge-warning font-mono';
    
    segmentsCountEl.textContent = `${segments} ${segments === 1 ? 'part' : 'parts'}`;
    ratePerSmsEl.textContent = `GH₵ ${rate.toFixed(2)} / SMS`;
    totalCostEl.textContent = `GH₵ ${Number(totalCost).toLocaleString('en-US', { minimumFractionDigits: 2 })}`;
    unitCreditsEl.textContent = `${Math.round(totalCredits).toLocaleString()} Units`;
  }

  volumeSlider.addEventListener('input', () => {
    volumeInput.value = volumeSlider.value;
    updatePricing();
  });

  volumeInput.addEventListener('input', () => {
    let val = parseInt(volumeInput.value, 10);
    if (isNaN(val) || val < 1) val = 1;
    if (val > 100000) val = 100000;
    volumeSlider.value = val;
    updatePricing();
  });

  destTypeSelect.addEventListener('change', updatePricing);
  messageInput.addEventListener('input', updatePricing);

  updatePricing();
}

async function loadPublicPlans() {
  try {
    const pRes = await fetch('/api/plans');
    if (pRes.ok) {
      const pData = await pRes.json();
      if (pData.pricing && pData.pricing.customSenderIdFeeGHS) {
        currentCustomSenderIdFee = Number(pData.pricing.customSenderIdFeeGHS);
        const feeBadge = document.getElementById('dash-sid-fee-badge');
        if (feeBadge) feeBadge.textContent = currentCustomSenderIdFee > 0 ? `₵${currentCustomSenderIdFee.toFixed(2)}` : 'Free';
        const feeBtn = document.getElementById('dash-sid-fee-btn');
        if (feeBtn) feeBtn.textContent = currentCustomSenderIdFee > 0 ? `₵${currentCustomSenderIdFee.toFixed(2)}` : 'free';
      }
    }
  } catch (e) {}

  const container = document.getElementById('plans-grid-container');
  if (!container) return;

  const plans = [
    { id: 1, priceGHS: 20, credits: 400, tag: 'Starter' },
    { id: 2, priceGHS: 50, credits: 1000, tag: 'Basic' },
    { id: 3, priceGHS: 100, credits: 2000, tag: 'Growth', popular: true },
    { id: 4, priceGHS: 200, credits: 4000, tag: 'Pro' },
    { id: 5, priceGHS: 500, credits: 10000, tag: 'Business' },
    { id: 6, priceGHS: 1000, credits: 20000, tag: 'Scale' }
  ];

  container.innerHTML = plans.map(plan => `
    <div class="ks-card relative flex flex-col p-5 ${plan.popular ? '!border-ember-500 ring-1 ring-ember-500' : ''}">
      ${plan.popular ? '<span class="absolute -top-2.5 left-4 rounded-full bg-ember-500 px-2 py-0.5 text-[10px] font-semibold text-white dark:bg-ember-400 dark:text-night-950">Most picked</span>' : ''}
      <div class="text-[13px] font-medium text-ink dark:text-slate-400">${plan.tag}</div>
      <div class="mt-1.5 text-2xl font-semibold tracking-tight text-navy-900 dark:text-white">GH₵ ${plan.priceGHS.toLocaleString()}</div>
      <div class="mt-0.5 text-sm text-ink dark:text-slate-400">${plan.credits.toLocaleString()} credits</div>
      <button class="cta-gate-register btn-block btn-sm mt-auto ${plan.popular ? 'ks-btn-primary' : 'ks-btn-ghost'}" style="margin-top:1.25rem">
        Buy credits
      </button>
    </div>
  `).join('');

  container.querySelectorAll('.cta-gate-register').forEach(btn => {
    btn.addEventListener('click', () => {
      if (currentUser) {
        navigate('dashboard');
      } else {
        navigate('register');
      }
    });
  });
}

/* --------------------------------------------------------------------------
   7. SENDER ID VALIDATOR & CODE SNIPPETS
   -------------------------------------------------------------------------- */
function initSenderIdValidator() {
  const input = document.getElementById('sid-validator-input');
  const statusBadge = document.getElementById('sid-status-badge');
  const feedbackList = document.getElementById('sid-feedback-list');

  if (!input || !statusBadge) return;

  input.addEventListener('input', () => {
    const val = input.value.trim();
    const len = val.length;
    const isAlphaNum = /^[a-zA-Z0-9_-]+$/.test(val);
    const hasOnlyDigits = /^[0-9]+$/.test(val);

    const issues = [];
    if (len === 0) {
      issues.push('Enter a custom Sender ID (3 to 11 characters).');
    } else {
      if (len < 3) issues.push('Must be at least 3 characters long.');
      if (len > 11) issues.push('Cannot exceed 11 characters.');
      if (!isAlphaNum) issues.push('Only letters, numbers, hyphens allowed.');
      if (hasOnlyDigits) issues.push('Cannot be purely numbers.');
    }

    if (issues.length === 0) {
      statusBadge.textContent = 'Valid Sender ID';
      statusBadge.className = 'badge badge-success font-bold py-3 px-4 text-xs';
      feedbackList.innerHTML = '<li class="font-semibold text-teal-600 dark:text-teal-400">Looks good! You can request it from your dashboard.</li>';
    } else {
      statusBadge.textContent = 'Needs changes';
      statusBadge.className = 'badge badge-warning font-bold py-3 px-4 text-xs';
      feedbackList.innerHTML = issues.map(i => `<li class="text-slate-600 dark:text-slate-400">• ${i}</li>`).join('');
    }
  });
}

function initApiCodeSnippets() {
  const langTabs = document.querySelectorAll('.api-lang-tab');
  const codeBlocks = document.querySelectorAll('.api-code-snippet');

  langTabs.forEach(tab => {
    tab.addEventListener('click', () => {
      langTabs.forEach(t => t.classList.remove('tab-active', 'bg-blue-600', 'text-white'));
      tab.classList.add('tab-active', 'bg-blue-600', 'text-white');

      const targetLang = tab.getAttribute('data-lang');
      document.querySelectorAll('.copy-btn').forEach(b => b.setAttribute('data-target', `code-display-${targetLang}`));
      codeBlocks.forEach(block => {
        if (block.getAttribute('data-lang') === targetLang) {
          block.classList.remove('hidden');
        } else {
          block.classList.add('hidden');
        }
      });
    });
  });

  document.querySelectorAll('.copy-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const targetId = btn.getAttribute('data-target');
      const textEl = document.getElementById(targetId);
      if (textEl) {
        navigator.clipboard.writeText(textEl.textContent.trim());
        btn.textContent = 'Copied!';
        setTimeout(() => btn.textContent = 'Copy', 1500);
      }
    });
  });
}

function initScrollAnimations() {
  const scrollElements = document.querySelectorAll('.scroll-reveal, .scroll-reveal-left, .scroll-reveal-right');
  const observer = new IntersectionObserver((entries) => {
    entries.forEach(entry => {
      if (entry.isIntersecting) entry.target.classList.add('is-visible');
    });
  }, { threshold: 0.1 });
  scrollElements.forEach(el => observer.observe(el));
}

function escapeHtml(str) {
  return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/* --------------------------------------------------------------------------
   PASSWORD SHOW / HIDE
   -------------------------------------------------------------------------- */
function initPasswordToggles() {
  document.querySelectorAll('.ks-toggle-password').forEach(btn => {
    btn.addEventListener('click', () => {
      const input = document.getElementById(btn.getAttribute('data-target'));
      if (!input) return;
      const show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      btn.textContent = show ? 'Hide' : 'Show';
    });
  });
}

/* --------------------------------------------------------------------------
   LIVE PHONE PREVIEW IN THE SMS COMPOSER
   -------------------------------------------------------------------------- */
function initComposerPreview() {
  const messageInput = document.getElementById('dash-sms-message');
  const senderSelect = document.getElementById('dash-sms-sender-id');
  const previewText = document.getElementById('dash-sms-preview-text');
  const previewSender = document.getElementById('dash-sms-preview-sender');
  if (!messageInput || !previewText) return;

  const placeholder = 'Your message will appear here.';
  const update = () => {
    const text = messageInput.value.trim();
    // Show a {name} message the way one person will see it.
    previewText.textContent = text ? text.replace(/\{\s*name\s*\}/gi, 'Abena Mensah').replace(/\{\s*first_?name\s*\}/gi, 'Abena') : placeholder;
    previewText.classList.toggle('text-ink', !text);
    if (previewSender && senderSelect) previewSender.textContent = senderSelect.value || 'Your sender ID';
  };
  messageInput.addEventListener('input', update);
  if (senderSelect) {
    senderSelect.addEventListener('change', update);
    // Sender IDs are loaded after sign-in; keep the preview in sync when options change.
    new MutationObserver(update).observe(senderSelect, { childList: true });
  }
  update();
}

/* --------------------------------------------------------------------------
   "WHO IT'S FOR" AUDIENCE SWITCHER (landing page)
   -------------------------------------------------------------------------- */
function initAudienceSwitcher() {
  const tabs = Array.from(document.querySelectorAll('.ks-aud-tab'));
  const panels = document.querySelectorAll('[data-audience-panel]');
  if (!tabs.length) return;

  const select = (key) => {
    tabs.forEach(t => t.setAttribute('aria-selected', String(t.dataset.audience === key)));
    panels.forEach(p => p.classList.toggle('hidden', p.dataset.audiencePanel !== key));
  };

  // Rotate through audiences until the visitor picks one (skipped for reduced motion)
  let timer = null;
  const reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (!reduce) {
    let i = 0;
    timer = setInterval(() => { i = (i + 1) % tabs.length; select(tabs[i].dataset.audience); }, 5000);
  }
  const stop = () => { if (timer) { clearInterval(timer); timer = null; } };

  tabs.forEach((tab, idx) => {
    tab.addEventListener('click', () => { stop(); select(tab.dataset.audience); });
    tab.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowRight' && e.key !== 'ArrowDown' && e.key !== 'ArrowLeft' && e.key !== 'ArrowUp') return;
      e.preventDefault(); stop();
      const next = tabs[(idx + (e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : tabs.length - 1)) % tabs.length];
      select(next.dataset.audience); next.focus();
    });
  });
}

/* --------------------------------------------------------------------------
   EMAIL PRICES ON THE LANDING PAGE (kept in step with the server's price list)
   -------------------------------------------------------------------------- */
async function loadEmailPricing() {
  const boxes = { transactional: document.getElementById('email-prices-transactional'), marketing: document.getElementById('email-prices-marketing') };
  if (!boxes.transactional || !boxes.marketing) return;
  try {
    const res = await fetch('/api/email/pricing');
    const data = await res.json();
    if (!data.ok || !data.pricing) return;
    const n = v => Number(v).toLocaleString();
    for (const type of ['transactional', 'marketing']) {
      const packs = (data.pricing[type] && data.pricing[type].packs) || [];
      if (!packs.length) continue;
      boxes[type].innerHTML = packs.map(p => `
        <div class="flex items-center justify-between gap-3 py-3">
          <div><span class="text-base font-semibold text-navy-900 dark:text-white">${n(p.emails)}</span> <span class="text-sm text-ink dark:text-slate-400">emails</span>${p.popular ? ' <span class="ml-1 rounded-full bg-ember-500 px-2 py-0.5 align-middle text-[10px] font-semibold text-white dark:bg-ember-400 dark:text-night-950">Most picked</span>' : ''}</div>
          <div class="text-right"><div class="text-base font-semibold text-navy-900 dark:text-white">GH₵ ${n(p.priceGHS)}</div><div class="text-xs text-ink dark:text-slate-400">GH₵ ${Number(p.perEmailGHS).toFixed(3)} each</div></div>
        </div>`).join('');
    }
  } catch (e) { /* keep the prices already in the page */ }
}
