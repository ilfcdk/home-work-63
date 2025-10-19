# Робота зі статичними файлами, Cookies та JWT на сервері Express

Цей проєкт розширює попередній сервер на Express, додаючи:
- віддачу **статичних файлів** (favicon),
- збереження **користувацьких налаштувань у cookies** (тема: light/dark/auto),
- **JWT-авторизацію** (реєстрація/вхід/вихід, захист HTML-сторінок і write-операцій).

Браузер отримує HTML (PUG/EJS), CLI/скрипти — `text/plain` (content negotiation).

---

## Зміст

- [Можливості](#можливості)
- [Вимоги](#вимоги)
- [Встановлення](#встановлення)
- [Запуск](#запуск)
- [Налаштування середовища (ENV)](#налаштування-середовища-env)
- [Структура проєкту](#структура-проєкту)
- [Статика та favicon](#статика-та-favicon)
- [Теми та cookies](#теми-та-cookies)
- [JWT: реєстрація, вхід, захист маршрутів](#jwt-реєстрація-вхід-захист-маршрутів)
- [Content Negotiation](#content-negotiation)
- [Маршрути](#маршрути)
  - [/ (головна)](#-головна)
  - [/auth/*](#auth)
  - [/preferences/theme](#preferencestheme)
  - [/users (PUG)](#users-pug)
  - [/articles (EJS)](#articles-ejs)
- [Валідація, статус-коди, помилки](#валідація-статус-коди-помилки)
- [Приклади запитів (cURL)](#приклади-запитів-curl)
- [Поради та усунення проблем](#поради-та-усунення-проблем)

---

## Можливості

- **Статичні файли** з `/public` + **favicon** для всіх HTML-сторінок.
- **Cookies** для збереження обраної теми інтерфейсу (light/dark/auto).
- **JWT-авторизація**: реєстрація, вхід, вихід, захист сторінок і write-операцій.
- **PUG** для `/users`, **EJS** для `/articles`.
- **Content negotiation**: HTML для браузера, `text/plain` для CLI/скриптів.
- **PRG** (Post/Redirect/Get) + flash-повідомлення після дій у формах.
- **In-memory** сховище (Map) для users/articles, системний `id=0` не показується у списках.

---

## Вимоги

- Node.js 18+
- npm або yarn

---

## Встановлення

```bash
npm install
# або
yarn
```

Використовуються пакети: `express`, `pug`, `ejs`, `express-session`, `cookie-parser`, `serve-favicon`, `jsonwebtoken`, `bcryptjs`.

---

## Запуск

```bash
node src/server.mjs
# або з автоперезапуском (Node 18+)
node --watch src/server.mjs
```

Сервер слухає **порт 3000** (можна змінити через `PORT`).

Відкрий у браузері:
- Головна: `http://localhost:3000/`
- Users (PUG): `http://localhost:3000/users`
- Articles (EJS): `http://localhost:3000/articles`
- Логін/Реєстрація: `http://localhost:3000/auth/login`, `http://localhost:3000/auth/register`

---

## Налаштування середовища (ENV)

- `PORT` — порт сервера (за замовчуванням `3000`).
- `JWT_SECRET` — секрет для підпису JWT (дефолт: `dev-jwt-secret`).
- `JWT_ACCESS_TTL` — строк дії access-токена (напр. `15m`, `1h`; дефолт: `15m`).
- `SECURITY_ENABLED` — `1` вмикає **рольовий** guard для write-операцій над статтями (`x-role: editor|admin` або роль із JWT). Без цього прапорця для статей достатньо просто бути залогіненим.
- `DELETE_MODE` — якщо `text`, DELETE повертає **200 OK** із текстом; інакше — RESTful **204 No Content**.
- `ENABLE_ROLE_DEV` — якщо `1`, доступний дев-роут для швидкого виставлення ролі в сесії: `GET /session/role/:role` (не потрібен у звичайному режимі).

**Приклад (Windows CMD):**
```bat
set PORT=3000
set JWT_SECRET=mysecret
set SECURITY_ENABLED=1
node src\server.mjs
```

---

## Структура проєкту

```
src/
├─ server.mjs
├─ views/
│  ├─ pug/
│  │  ├─ layout.pug
│  │  ├─ main.pug
│  │  ├─ auth-login.pug
│  │  ├─ auth-register.pug
│  │  ├─ users-index.pug
│  │  ├─ users-show.pug
│  │  └─ users-not-found.pug
│  └─ ejs/
│     ├─ layout.ejs
│     ├─ articles-index.ejs
│     ├─ articles-show.ejs
│     └─ articles-not-found.ejs
└─ public/
   ├─ favicon.ico
   └─ css/
      └─ styles.css
```

---

## Статика та favicon

- Увімкнено `express.static('/public')`.
- Підключено `serve-favicon` (якщо `public/favicon.ico` існує).
- У шаблонах PUG/EJS додано:
  ```html
  <link rel="icon" href="/favicon.ico">
  ```

---

## Теми та cookies

- Форма в шапці дозволяє встановити тему: `light`, `dark`, `auto`.
- Маршрут `POST /preferences/theme` зберігає вибір у cookie `theme`.
- На клієнті інлайн-скрипт читає cookie та встановлює `data-theme` на `<html>`; для `auto` реагує на зміну системної теми.
- Тема також передається в шаблони через `res.locals.theme`.

---

## JWT: реєстрація, вхід, захист маршрутів

- **Реєстрація**: `POST /auth/register` (email, password, role?=user) — створює обліковку в пам’яті.
- **Вхід**: `POST /auth/login` — перевіряє обліковку, видає JWT у **httpOnly** cookie `access_token`.
- **Вихід**: `POST /auth/logout` — очищує cookie.
- **Захист**:
  - HTML-сторінки `/users` і `/articles` (списки та деталі) — доступні **лише залогіненим**. Незалогінений отримує редірект на `/` і флеш-повідомлення **«Необхідна авторизація»**.
  - **Write-операції** (POST/PUT/DELETE) по `users` та `articles` — **лише залогіненим**.  
    Для статей за прапорця `SECURITY_ENABLED=1` додатково вимагається роль `editor|admin`.
- Для API-кейсів (CLI/cURL) при відсутності авторизації повертається `401` з текстом `Unauthorize`.

---

## Content Negotiation

Сервер автоматично визначає формат відповіді:
- Браузер/`Accept: text/html` → **HTML** (через PUG/EJS).
- CLI/скрипти → **text/plain** (зручно для тестів і cURL).

---

## Маршрути

### `/` (головна)
- **GET /**  
  - HTML: `main.pug` (+ відображення флеш-повідомлень)
  - text: `Get root route`

---

### `/auth/*`
- **GET /auth/login** — форма входу (HTML).
- **GET /auth/register** — форма реєстрації (HTML).
- **POST /auth/register** — створює користувача (in-memory).  
  HTML: редірект на `/auth/login` з флешем `Registered` · API: `201 Registered`.
- **POST /auth/login** — видає JWT у `access_token` httpOnly cookie.  
  HTML: редірект на `/` з флешем `Logged in` · API: `200 Logged in`.  
  Невдала спроба (HTML) → редірект на `/` із флешем `Unauthorize` (API → `401 Unauthorize`).
- **POST /auth/logout** — очищує cookie та редіректить на `/` (API → `204`).

---

### `/preferences/theme`
- **POST /preferences/theme** — зберігає тему (`light|dark|auto`) у cookie `theme`.  
  HTML: PRG-редірект назад (`referer`) · API: `200 Theme saved`.

---

### `/users` (PUG)
> **HTML-сторінки доступні лише залогіненим** (JWT у cookie).  
> API GET лишається відкритим для сумісності — повертає `text/plain`.

- **GET /users**  
  - HTML: список користувачів, форма створення (Прізвище*, Імʼя*, Email?, Інфо?) + flash.  
  - text: `Get users route`.
- **POST /users** (тільки залогінені)  
  - HTML-форма: `surname`, `firstName`, `email?`, `info?`  
  - JSON API (сумісність): `{ "name": "..." }`  
  - HTML: редірект на `/users` з flash `Post users route` · API: `201 Post users route`.
- **GET /users/:userId**  
  - HTML: деталі або `404`-сторінка, якщо не існує.  
  - text: `Get user by Id route: {userId}` (для валідного числового ID).
- **PUT /users/:userId** (тільки залогінені)  
  - HTML/JSON аналогічно `POST`.  
  - text: `200 Put user by Id route: {userId}`.
- **DELETE /users/:userId** (тільки залогінені)  
  - `204` або `200` з текстом (залежно від `DELETE_MODE`).

---

### `/articles` (EJS)
> **HTML-сторінки доступні лише залогіненим**.  
> Write-операції при `SECURITY_ENABLED=1` потребують ролі `editor|admin`.

- **GET /articles**  
  - HTML: список статей, форма створення (textarea ширша/вища) + flash.  
  - text: `Get articles route`.
- **POST /articles** (тільки залогінені; + роль якщо ввімкнена)  
  - HTML: редірект на `/articles` з flash `Post articles route` · API: `201 Post articles route`.
- **GET /articles/:articleId**  
  - HTML: деталі або `404`-сторінка.  
  - text: `Get article by Id route: {articleId}` (для валідного числового ID).
- **PUT /articles/:articleId** (тільки залогінені; + роль якщо ввімкнена)  
  - text: `200 Put article by Id route: {articleId}`.
- **DELETE /articles/:articleId** (тільки залогінені; + роль якщо ввімкнена)  
  - `204` або `200` з текстом (залежно від `DELETE_MODE`).

---

## Валідація, статус-коди, помилки

- **Валідація ID**: позитивне ціле (в т.ч. `0` — системний, у списках прихований).
- **Users**:
  - HTML-форма: `surname`*, `firstName`*; `email?`, `info?`.
  - JSON API: `{ "name": "..." }`.
  - Некоректні дані → `400 Bad Request`.
- **Articles**: `title`*; некоректні дані → `400 Bad Request`.
- **Статуси**:
  - GET (text): `200 OK`
  - POST (text): `201 Created`
  - PUT (text): `200 OK`
  - DELETE (text): `204 No Content` або `200 OK` (за `DELETE_MODE`)
  - HTML-404 для неіснуючих users/articles
  - Глобальні обробники: `404 Not Found`, `500 Internal Server Error` (підключені після маршрутів).

---

## Приклади запитів (cURL)

> Для HTML використовуйте браузер. CLI за замовчуванням отримає `text/plain`.

**Реєстрація / Вхід**
```bash
# Реєстрація
curl -i -X POST http://localhost:3000/auth/register \
  -H "Content-Type: application/json" \
  -d '{"email":"admin@example.com","password":"secret","role":"admin"}'

# Вхід (отримаєте Set-Cookie: access_token=...)
curl -i -X POST http://localhost:3000/auth/login \
  -H "Content-Type: application/json" \
  -d '{"email":"admin@example.com","password":"secret"}'
```

**Тема (cookies)**
```bash
curl -i -X POST http://localhost:3000/preferences/theme \
  -H "Content-Type: application/x-www-form-urlencoded" \
  -d "theme=dark"
```

**Users (API приклади)**
```bash
# Список
curl http://localhost:3000/users

# Створення (потрібен логін — передайте cookie з /auth/login)
curl -i -X POST http://localhost:3000/users \
  -H "Content-Type: application/json" \
  -H "Cookie: access_token=<ВАШ_ТОКЕН>" \
  -d '{"name":"Ada Lovelace"}'

# Деталі
curl http://localhost:3000/users/1
```

**Articles (API приклади)**
```bash
# Список
curl http://localhost:3000/articles

# Створення (потрібен логін; при SECURITY_ENABLED=1 також роль editor/admin)
curl -i -X POST http://localhost:3000/articles \
  -H "Content-Type: application/json" \
  -H "Cookie: access_token=<ВАШ_ТОКЕН>" \
  -d '{"title":"Hello from EJS"}'

# Деталі
curl http://localhost:3000/articles/1
```

**Примусове HTML у CLI (за потреби)**
```bash
curl -H "Accept: text/html" http://localhost:3000/users
curl -H "Accept: text/html" http://localhost:3000/articles
```

---

## Поради та усунення проблем

- **Незалогінений доступ до HTML-users/articles** → редірект на `/` з повідомленням **«Необхідна авторизація»**; для API повертається `401 Unauthorize`.
- **Порожні списки** — це нормально: дані in-memory, зникають після перезапуску.
- **Favicon** не працює? Перевірте, що `public/favicon.ico` існує.
- **Стилі** не застосовуються? Переконайтесь, що `public/css/styles.css` підключено у `layout.pug`/`layout.ejs`.
- **SECURITY_ENABLED=1** і `403` на статті — потрібна роль `editor|admin` (задається при реєстрації або іншим способом).
- **JWT** — зберігається тільки як httpOnly cookie; для API викликів передавайте cookie (див. приклади вище).

---

Готово! Сервіс віддає favicon, запам’ятовує тему у cookies, працює з JWT (реєстрація, логін, захист HTML-сторінок та write-операцій), а також лишається сумісним із CLI-викликами завдяки `text/plain` відповідям. Порт за замовчуванням — **3000**.
