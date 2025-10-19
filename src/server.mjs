// Реалізація EXPRESS сервера відповідно до завдання, описаного у файлі ASSIGNMENT.md

// Імпортуємо необхідні модулі
import express from 'express';
import session from 'express-session';
import cookieParser from 'cookie-parser';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import pug from 'pug';
import ejs from 'ejs';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import favicon from 'serve-favicon';

// Створюємо EXPRESS сервер
const app = express();

/**
 * ====== РЕЖИМИ СУМІСНОСТІ (ENV) ======
 * SECURITY_ENABLED:
 *   - '1' → увімкнути guard ролей для write-операцій над статтями
 *   - інше → рольовий guard вимкнено (але JWT-логін все одно потрібен)
 *
 * DELETE_MODE:
 *   - 'text' → повертати 200 і фразу "Delete ... by Id route: {id}"
 *   - інше → RESTful 204 No Content (за замовчуванням)
 *
 * JWT_SECRET:
 *   - секрет для підпису токенів (за замовчуванням 'dev-jwt-secret')
 * JWT_ACCESS_TTL:
 *   - строк дії access-токена (напр. '15m', '1h')
 */
const SECURITY_ENABLED = process.env.SECURITY_ENABLED === '1';
const DELETE_MODE = process.env.DELETE_MODE === 'text' ? 'text' : '204';
const JWT_SECRET = process.env.JWT_SECRET || 'dev-jwt-secret';
const ACCESS_TTL = process.env.JWT_ACCESS_TTL || '15m';

// ===== Мідлвари базового рівня =====

// Cookies — ОБОВʼЯЗКОВО до сесій
app.use(cookieParser());

// JSON / forms
app.use(express.json());
app.use(express.urlencoded({ extended: false }));

// Акуратний 400 для кривого JSON (замість глобального 500)
app.use((err, req, res, next) => {
  if (err && err.type === 'entity.parse.failed') {
    res.type('text/plain; charset=utf-8');
    return res.status(400).send('Bad Request');
  }
  return next(err);
});

// Сесії (для флешів; у продакшні використовуйте зовнішнє сховище)
app.use(session({
  name: 'sid',
  secret: 'dev-secret',
  resave: false,
  saveUninitialized: false,
  cookie: { httpOnly: true, sameSite: 'lax' }
}));

// Примітивний кореляційний ID для логів
let rid = 0;
app.use((req, _res, next) => {
  req.id = (++rid).toString().padStart(6, '0');
  next();
});

// ---- View engines + статика ----
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.resolve(path.dirname(__filename));

app.engine('pug', pug.__express);
app.engine('ejs', ejs.__express);

app.set('views', [
  path.join(__dirname, 'views', 'pug'),
  path.join(__dirname, 'views', 'ejs'),
]);

// Статика
app.use('/public', express.static(path.join(__dirname, 'public'), {
  fallthrough: true,
  maxAge: '7d',
}));

// Favicon (безпечне підключення: не падаємо, якщо файла нема)
const favPath = path.join(__dirname, 'public', 'favicon.ico');
if (fs.existsSync(favPath)) {
  app.use(favicon(favPath));
} else {
  console.warn('[warn] favicon not found at', favPath, '— skipping serve-favicon');
  app.get('/favicon.ico', (_req, res) => res.status(204).end());
}

// ---- Контент-неґоціація: HTML vs text/plain ----
function wantsHtml(req) {
  const accept = String(req.headers['accept'] || '').toLowerCase();
  if (accept.includes('text/html')) return true;
  const ua = String(req.headers['user-agent'] || '').toLowerCase();
  if (/(mozilla|chrome|safari|edg|firefox|opera)/i.test(ua)) return true;
  return false; // CLI / тести → text/plain
}

app.use((req, res, next) => {
  res.type(wantsHtml(req) ? 'text/html; charset=utf-8' : 'text/plain; charset=utf-8');
  next();
});

// --------- МІДЛВАРИ ---------
function logRequests(req, res, next) {
  const start = Date.now();
  res.on('finish', () => {
    const ms = Date.now() - start;
    console.log(`${new Date().toISOString()} [${req.id}] ${req.method} ${req.originalUrl} -> ${res.statusCode} (${ms}ms)`);
  });
  next();
}

const isPositiveInt = (v) => /^\d+$/.test(String(v));
function validateIdParam(paramName) {
  return (req, res, next) => {
    const id = req.params[paramName];
    if (!isPositiveInt(id)) {
      return res.status(404).send('Not Found');
    }
    next();
  };
}

// Валідація тіла користувача: або (surname+firstName) для HTML-форм,
// або name для JSON API (сумісність з тестами)
function validateUserBody(req, res, next) {
  const b = req.body ?? {};
  const hasPerson =
    typeof b.surname === 'string' && b.surname.trim() !== '' &&
    typeof b.firstName === 'string' && b.firstName.trim() !== '';
  const hasName = typeof b.name === 'string' && b.name.trim() !== '';
  if (hasPerson || hasName) return next();
  return res.status(400).send('Bad Request');
}

function validateArticleBody(req, res, next) {
  const { title } = req.body ?? {};
  if (typeof title !== 'string' || title.trim() === '') {
    return res.status(400).send('Bad Request');
  }
  next();
}

// Guard ролей для /articles (write) — використовується лише, якщо SECURITY_ENABLED=1
function guardArticlesWrite(req, res, next) {
  const roleHeader = String(req.headers['x-role'] ?? '').toLowerCase().trim();
  const roleSession = String(req.session?.userRole ?? '').toLowerCase().trim();
  const role = roleHeader || roleSession; // або через сесію, або через заголовок
  if (role === 'editor' || role === 'admin') {
    return next();
  }
  return res.status(403).send('Forbidden');
}

// --------- "МОДЕЛІ" (in-memory) ---------
const users = new Map();
const articles = new Map();
let userSeq = 1;
let articleSeq = 1;

// SEED: системні сутності з ID=0 (не показуються у списках)
if (!users.has(0)) {
  users.set(0, { id: 0, surname: '', firstName: '', email: '', info: '', name: 'System User' });
}
if (!articles.has(0)) {
  articles.set(0, { id: 0, title: 'System Article' });
}

// Улюблена тема з cookies → у шаблони (PUG/EJS)
app.use((req, res, next) => {
  res.locals.theme = req.cookies?.theme || 'light';
  next();
});

// Поточний користувач із JWT cookie → в шаблони (res.locals.currentUser)
app.use((req, res, next) => {
  res.locals.currentUser = null;
  const token = req.cookies?.access_token;
  if (token) {
    try {
      const payload = jwt.verify(token, JWT_SECRET);
      req.auth = payload;
      res.locals.currentUser = { id: payload.sub, role: payload.role };
    } catch (_) { /* ігноруємо невалідний/протермінований токен */ }
  }
  next();
});

// --------- ХЕЛПЕРИ ВІДПОВІДЕЙ 401 ---------
function sendUnauthorized(req, res) {
  const message = 'Unauthorize'; // саме так
  if (wantsHtml(req)) {
    req.session.flash = message;
    return res.redirect(303, '/');
  }
  return res.status(401).send(message);
}

// 401 для HTML-сторінок українською + редірект на головну
function sendUnauthorizedUA(req, res) {
  const message = 'Необхідна авторизація';
  if (wantsHtml(req)) {
    req.session.flash = message;
    return res.redirect(303, '/');
  }
  return res.status(401).send('Unauthorize'); // API/CLI
}

// JWT guard (обов’язковий логін для write-операцій / API)
function authGuardJWT(req, res, next) {
  const token = req.cookies?.access_token;
  if (!token) return sendUnauthorized(req, res);
  try {
    req.auth = jwt.verify(token, JWT_SECRET);
    return next();
  } catch {
    return sendUnauthorized(req, res);
  }
}
const requireLogin = authGuardJWT;

// Лише для HTML-сторінок: вимагати логін (для перегляду списків/деталок)
function requireLoginView(req, res, next) {
  if (!wantsHtml(req)) return next(); // API/CLI – пропускаємо
  const token = req.cookies?.access_token;
  if (!token) return sendUnauthorizedUA(req, res);
  try {
    req.auth = jwt.verify(token, JWT_SECRET);
    return next();
  } catch {
    return sendUnauthorizedUA(req, res);
  }
}

// Рольовий guard для статей — лише якщо SECURITY_ENABLED=1
const requireArticleRoleIfEnabled = (req, res, next) => {
  if (!SECURITY_ENABLED) return next();
  return guardArticlesWrite(req, res, next);
};

// ---------- JWT допоміжні речі ----------
function signAccess(user) {
  return jwt.sign({ sub: user.id, role: user.role || 'user' }, JWT_SECRET, { expiresIn: ACCESS_TTL });
}
function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.auth) return sendUnauthorized(req, res);
    if (!roles.length || roles.includes(String(req.auth.role))) return next();
    return res.status(403).send('Forbidden');
  };
}

// Дуже просте in-memory сховище обліковок (демо)
const authUsers = new Map(); // key: email -> { id, email, passHash, role }

// ---------- МАРШРУТИ ----------

// / — корінь (показує флеш-повідомлення, напр. "Unauthorize" або "Необхідна авторизація")
app.get('/', logRequests, (req, res) => {
  if (process.env.NODE_ENV === 'test') {
    return res.status(200).send('Get root route');
  }
  if (!wantsHtml(req)) {
    return res.status(200).send('Get root route');
  }

  const msg = req.session.flash || null;
  delete req.session.flash;

  return res.status(200).render('main.pug', { title: 'Main', msg });
});

// HTML-форми: Login/Register
app.get('/auth/login', (req, res) => {
  if (!wantsHtml(req)) return res.status(404).send('Not Found');
  const msg = req.session.flash || null;
  delete req.session.flash;
  return res.status(200).render('auth-login.pug', { title: 'Login', msg });
});
app.get('/auth/register', (req, res) => {
  if (!wantsHtml(req)) return res.status(404).send('Not Found');
  const msg = req.session.flash || null;
  delete req.session.flash;
  return res.status(200).render('auth-register.pug', { title: 'Register', msg });
});

// POST /auth/register
app.post('/auth/register', async (req, res, next) => {
  try {
    const email = String(req.body?.email || '').toLowerCase().trim();
    const password = String(req.body?.password || '');
    const role = String(req.body?.role || 'user').toLowerCase().trim();
    if (!email || !password) return res.status(400).send('Bad Request');
    if (authUsers.has(email)) return res.status(400).send('Bad Request');
    const passHash = await bcrypt.hash(password, 10);
    const id = `auth-${authUsers.size + 1}`;
    authUsers.set(email, { id, email, passHash, role });

    if (wantsHtml(req)) {
      req.session.flash = 'Registered';
      return res.redirect(303, '/auth/login');
    }
    return res.status(201).send('Registered');
  } catch (e) {
    next(e);
  }
});

// POST /auth/login
app.post('/auth/login', async (req, res, next) => {
  try {
    const email = String(req.body?.email || '').toLowerCase().trim();
    const password = String(req.body?.password || '');
    const rec = authUsers.get(email);
    if (!rec) return sendUnauthorized(req, res);
    const ok = await bcrypt.compare(password, rec.passHash);
    if (!ok) return sendUnauthorized(req, res);

    const access = signAccess(rec);
    res.cookie('access_token', access, {
      httpOnly: true,
      sameSite: 'lax',
      secure: process.env.NODE_ENV === 'production',
      maxAge: 15 * 60 * 1000, // 15 хв
    });

    if (wantsHtml(req)) {
      req.session.flash = 'Logged in';
      return res.redirect(303, '/');
    }
    return res.status(200).send('Logged in');
  } catch (e) {
    next(e);
  }
});

// POST /auth/logout
app.post('/auth/logout', (req, res) => {
  res.clearCookie('access_token');
  if (wantsHtml(req)) return res.redirect(303, '/');
  return res.status(204).end();
});

// GET /me — приклад захищеного маршруту
app.get('/me', requireLogin, (req, res) => {
  if (!wantsHtml(req)) {
    return res.status(200).send(`Hello user ${req.auth.sub} (role: ${req.auth.role})`);
  }
  return res.status(200).send(`Hello user ${req.auth.sub} (role: ${req.auth.role})`);
});

// COOKIES: збереження теми (light/dark/auto)
app.post('/preferences/theme', (req, res) => {
  const allowed = new Set(['light', 'dark', 'auto']);
  const theme = String(req.body?.theme || '').toLowerCase().trim();
  if (!allowed.has(theme)) return res.status(400).send('Bad Request');

  res.cookie('theme', theme, {
    httpOnly: false,         // UI-преференс: можна читати на фронті
    sameSite: 'lax',
    maxAge: 90 * 24 * 3600 * 1000, // 90 днів
  });

  const back = req.get('referer') || '/';
  if (wantsHtml(req)) return res.redirect(303, back);
  return res.status(200).send('Theme saved');
});

// ===== USERS (PUG для HTML, text/plain для API/тестів) =====
const usersRouter = express.Router();

usersRouter.get('/', requireLoginView, (req, res) => {
  if (!wantsHtml(req)) {
    return res.status(200).send('Get users route');
  }
  const list = Array.from(users.values())
    .filter(u => u.id !== 0) // приховуємо системний ID=0
    .sort((a, b) => a.id - b.id);

  const msg = req.session.flash || null;
  delete req.session.flash;

  return res.status(200).render('users-index.pug', {
    title: 'Users',
    users: list,
    msg,
  });
});

// CREATE user — лише для залогінених
usersRouter.post('/', requireLogin, validateUserBody, (req, res) => {
  const b = req.body ?? {};
  const id = userSeq++;

  let record;
  if ((b.surname && b.firstName) || wantsHtml(req)) {
    const surname = String(b.surname || '').trim();
    const firstName = String(b.firstName || '').trim();
    const email = String(b.email || '').trim();
    const info = String(b.info || '').trim();
    const displayName = `${surname} ${firstName}`.trim() || String(b.name || '').trim();
    record = { id, surname, firstName, email, info, name: displayName };
  } else {
    const name = String(b.name || '').trim();
    record = { id, name };
  }

  users.set(id, record);

  if (wantsHtml(req)) {
    req.session.flash = 'Post users route';
    return res.redirect(303, '/users');
  }
  return res.status(201).send('Post users route');
});

usersRouter.get('/:userId', requireLoginView, validateIdParam('userId'), (req, res) => {
  const { userId } = req.params;
  const id = Number(userId);
  const exists = users.has(id);

  if (!wantsHtml(req)) {
    return res.status(200).send(`Get user by Id route: ${userId}`);
  }

  if (!exists) {
    return res.status(404).render('users-not-found.pug', {
      title: 'User not found',
      userId: id,
    });
  }

  const entity = users.get(id);
  return res.status(200).render('users-show.pug', {
    title: `User ${id}`,
    user: entity,
  });
});

// UPDATE user — лише для залогінених
usersRouter.put('/:userId', requireLogin, validateIdParam('userId'), validateUserBody, (req, res) => {
  const { userId } = req.params;
  const b = req.body ?? {};
  const id = Number(userId);

  if (b.surname && b.firstName) {
    const surname = String(b.surname || '').trim();
    const firstName = String(b.firstName || '').trim();
    const email = String(b.email || '').trim();
    const info = String(b.info || '').trim();
    const displayName = `${surname} ${firstName}`.trim();
    users.set(id, { id, surname, firstName, email, info, name: displayName });
  } else {
    const name = String(b.name || '').trim();
    users.set(id, { id, name });
  }

  res.status(200).send(`Put user by Id route: ${userId}`);
});

// DELETE user — лише для залогінених
usersRouter.delete('/:userId', requireLogin, validateIdParam('userId'), (req, res) => {
  const { userId } = req.params;
  const id = Number(userId);
  if (id !== 0) users.delete(id); // системного не чіпаємо
  if (DELETE_MODE === 'text') {
    return res.status(200).send(`Delete user by Id route: ${userId}`);
  }
  return res.status(204).end();
});

app.use('/users', usersRouter);

// ===== ARTICLES (EJS для HTML, text/plain для API/тестів) =====
const articlesRouter = express.Router();

articlesRouter.get('/', requireLoginView, async (req, res) => {
  try {
    if (!wantsHtml(req)) {
      return res.status(200).send('Get articles route');
    }

    const list = Array.from(articles.values())
      .filter(a => a.id !== 0) // приховуємо системний ID=0
      .sort((a, b) => a.id - b.id);

    const msg = req.session.flash || null;
    delete req.session.flash;

    const contentHtml = await new Promise((resolve, reject) => {
      ejs.renderFile(
        path.join(__dirname, 'views', 'ejs', 'articles-index.ejs'),
        { title: 'Articles', articles: list, msg },
        (err, html) => (err ? reject(err) : resolve(html))
      );
    });

    return res.status(200).render('layout.ejs', { title: 'Articles', body: contentHtml });
  } catch (err) {
    console.error('[GET /articles] render error:', err);
    return res.status(500).type('text/plain; charset=utf-8').send('Internal Server Error');
  }
});

// CREATE article — лише для залогінених (+ за ролями, якщо SECURITY_ENABLED=1)
articlesRouter.post('/', requireLogin, requireArticleRoleIfEnabled, validateArticleBody, (req, res) => {
  const { title } = req.body;
  const id = articleSeq++;
  articles.set(id, { id, title: title.trim() });

  if (wantsHtml(req)) {
    req.session.flash = 'Post articles route';
    return res.redirect(303, '/articles');
  }
  return res.status(201).send('Post articles route');
});

articlesRouter.get('/:articleId', requireLoginView, validateIdParam('articleId'), (req, res) => {
  const { articleId } = req.params;
  const id = Number(articleId);
  const exists = articles.has(id);

  if (!wantsHtml(req)) {
    return res.status(200).send(`Get article by Id route: ${articleId}`);
  }

  if (!exists) {
    return ejs.renderFile(
      path.join(__dirname, 'views', 'ejs', 'articles-not-found.ejs'),
      { title: 'Article not found', articleId: id },
      (err, html) => {
        if (err) { console.error(err); return res.status(500).send('Internal Server Error'); }
        return res.status(404).render('layout.ejs', { title: 'Article not found', body: html });
      }
    );
  }

  const entity = articles.get(id);
  return ejs.renderFile(
    path.join(__dirname, 'views', 'ejs', 'articles-show.ejs'),
    { title: `Article ${id}`, article: entity },
    (err, html) => {
      if (err) { console.error(err); return res.status(500).send('Internal Server Error'); }
      return res.status(200).render('layout.ejs', { title: `Article ${id}`, body: html });
    }
  );
});

// UPDATE article — лише для залогінених (+ роль за потреби)
articlesRouter.put('/:articleId', requireLogin, requireArticleRoleIfEnabled, validateIdParam('articleId'), validateArticleBody, (req, res) => {
  const { articleId } = req.params;
  const { title } = req.body;
  const id = Number(articleId);
  articles.set(id, { id, title: title.trim() }); // upsert
  res.status(200).send(`Put article by Id route: ${articleId}`);
});

// DELETE article — лише для залогінених (+ роль за потреби)
articlesRouter.delete('/:articleId', requireLogin, requireArticleRoleIfEnabled, validateIdParam('articleId'), (req, res) => {
  const { articleId } = req.params;
  const id = Number(articleId);
  if (id !== 0) articles.delete(id); // системного не чіпаємо
  if (DELETE_MODE === 'text') {
    return res.status(200).send(`Delete article by Id route: ${articleId}`);
  }
  return res.status(204).end();
});

app.use('/articles', articlesRouter);

// Приклад захищеного маршруту з ролями
app.get('/admin/ping', requireLogin, requireRole('admin', 'editor'), (req, res) => {
  res.status(200).send('pong');
});

// ---------- ГЛОБАЛЬНІ ОБРОБНИКИ ----------
app.use((req, res) => {
  res.status(404).send('Not Found');
});

app.use((err, req, res, next) => {
  console.error(err?.stack || err);
  res.status(500).send('Internal Server Error');
});

// Ловимо фатальні невраховані помилки процесу
process.on('unhandledRejection', (err) => {
  console.error('unhandledRejection:', err);
});
process.on('uncaughtException', (err) => {
  console.error('uncaughtException:', err);
  // у продакшні доцільно завершувати процес і перезапускати
});

// ---------- СТВОРЕННЯ СЕРВЕРА ----------
const PORT = process.env.PORT ? Number(process.env.PORT) : 3000; // дефолт 3000
const HOST = process.env.HOST || '0.0.0.0';
const server = app.listen(PORT, HOST, () => {
  console.log(`[boot] server listening on http://${HOST}:${PORT}`);
});

// Експорт для тестів
export { server, app };
