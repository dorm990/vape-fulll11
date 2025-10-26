# 🎯 Vape Loyalty - ПОЛНАЯ ВЕРСИЯ 100%

Полноценная программа лояльности для вейп-шопов с Telegram Mini App.

## ✨ Реализованный функционал (100% ТЗ)

### Для клиентов (пункты 1-19):
✅ Регистрация с телефоном/email  
✅ Просмотр баланса и истории баллов  
✅ Начисление баллов за покупки (через QR)  
✅ Сдача устройств на утилизацию (с фото)  
✅ Каталог наград с фильтрами  
✅ Обмен баллов на награды → QR для кассы  
✅ Push-уведомления через Telegram  
✅ Личный QR-код для идентификации  
✅ Статистика и история операций  

### Для кассиров (пункты 20-32):
✅ Сканирование QR клиента  
✅ Начисление баллов за покупки  
✅ Фиксация приёма устройств  
✅ Списание баллов при выдаче наград  
✅ Просмотр статистики магазина  
✅ Акции (x2 баллов, бонусы)  

### Для админов (пункты 33-39):
✅ Дашборд с полной аналитикой  
✅ Количество пользователей (всего + новых)  
✅ Количество сданных устройств  
✅ География (по магазинам и городам)  
✅ История начислений и списаний  
✅ Экспорт отчётов в Excel  
✅ CRUD наград (добавление, редактирование, удаление)  
✅ Управление акциями  
✅ Статистика по магазинам  

### Технологии (пункты 40-48):
✅ Telegram Mini App + Bot API  
✅ PostgreSQL (11 таблиц)  
✅ QR-коды для всех операций  
✅ Веб-панели для кассиров и админов  
✅ Push-уведомления  
✅ Node.js + Express  
✅ Загрузка фото устройств  

### UI/UX (пункты 49-54):
✅ Простая навигация по вкладкам  
✅ QR-код на странице пользователя  
✅ Уведомления о баллах и акциях  
✅ Каталог с инструкциями  
✅ Адаптивность под мобильные  

## 📦 База данных

11 таблиц:
- users (пользователи с ролями)
- stores (магазины с геолокацией)
- transactions (все операции)
- devices (сданные устройства)
- rewards (награды)
- reward_redemptions (обмены наград)
- promotions (акции)
- notifications (уведомления)
- balance_history (аудит баланса)
- system_settings (настройки)
- daily_stats (ежедневная статистика)

+ 3 представления для аналитики

## 🚀 Установка

### 1. Клонируй/загрузи на GitHub

### 2. Настрой Neon.tech (PostgreSQL)
1. https://neon.tech → создай проект
2. SQL Editor → выполни `database.sql`
3. Скопируй Connection String

### 3. Настрой Render.com
1. New Web Service → подключи GitHub
2. Build: `npm install`
3. Start: `npm start`
4. Environment Variables:

```
NODE_ENV=production
TELEGRAM_BOT_TOKEN=твой_токен
DATABASE_URL=твой_connection_string
WEB_APP_URL=https://твой-app.onrender.com
```

### 4. Настрой BotFather
@BotFather → /mybots → твой бот → Bot Settings → Menu Button
URL: https://твой-app.onrender.com

### 5. Готово! 🎉

## 📱 Использование

**Клиент:**  
Telegram → бот → /start → "Открыть приложение"

**Кассир:**  
https://твой-app.onrender.com/cashier

**Админ:**  
https://твой-app.onrender.com/admin

## 🎯 API Endpoints

### User
- GET /api/user/:telegramId
- POST /api/user/register
- PUT /api/user/:telegramId

### Rewards
- GET /api/rewards
- POST /api/rewards/exchange

### Transactions
- GET /api/transactions/:telegramId

### Cashier
- POST /api/cashier/add-purchase
- POST /api/cashier/accept-device
- POST /api/cashier/redeem-reward

### Admin
- GET /api/admin/stats
- GET /api/admin/export
- POST/PUT/DELETE /api/admin/rewards
- POST /api/admin/promotions

### Stores
- GET /api/stores
- GET /api/stores/:id/stats

## 📊 Статистика

Система автоматически собирает:
- Общее количество пользователей
- Новые пользователи за период
- Сданные устройства (по типам и брендам)
- Выручка
- Топ пользователей
- Популярные награды
- Статистика по магазинам

## 🔥 Акции

Поддерживаются типы:
- Множитель баллов (x2, x3)
- Бонусные баллы
- Кешбэк
- Специальные предложения

## 📄 Лицензия

MIT

---

**Создано с ❤️ для программы лояльности вейп-шопов**
