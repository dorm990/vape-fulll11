require('dotenv').config();
const express = require('express');
const { Pool } = require('pg');
const TelegramBot = require('node-telegram-bot-api');
const path = require('path');
const multer = require('multer');
const QRCode = require('qrcode');
const { v4: uuidv4 } = require('uuid');
const ExcelJS = require('exceljs');

const app = express();
const PORT = process.env.PORT || 3000;

// Middleware
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(express.static('public'));

// File upload
const storage = multer.memoryStorage();
const upload = multer({ 
    storage: storage,
    limits: { fileSize: 10 * 1024 * 1024 },
    fileFilter: (req, file, cb) => {
        if (file.mimetype.startsWith('image/')) {
            cb(null, true);
        } else {
            cb(new Error('Only images allowed'));
        }
    }
});

// Database
const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: process.env.NODE_ENV === 'production' ? { rejectUnauthorized: false } : false
});

pool.connect((err, client, release) => {
    if (err) {
        console.error('❌ Ошибка БД:', err.message);
    } else {
        console.log('✅ База данных подключена');
        release();
    }
});

// Telegram Bot
const bot = new TelegramBot(process.env.TELEGRAM_BOT_TOKEN, { polling: false });

if (process.env.NODE_ENV === 'production' && process.env.RENDER_EXTERNAL_HOSTNAME) {
    const webhookUrl = `https://${process.env.RENDER_EXTERNAL_HOSTNAME}/webhook`;
    bot.setWebHook(webhookUrl).then(() => {
        console.log('✅ Webhook:', webhookUrl);
    }).catch(err => console.error('❌ Webhook error:', err.message));
}

app.post('/webhook', (req, res) => {
    bot.processUpdate(req.body);
    res.sendStatus(200);
});

// Helper: Send notification
async function sendNotification(telegramId, message, buttons = null) {
    try {
        const options = buttons ? { reply_markup: { inline_keyboard: buttons } } : {};
        await bot.sendMessage(telegramId, message, options);
        
        // Save to DB
        const userResult = await pool.query('SELECT id FROM users WHERE telegram_id = $1', [telegramId]);
        if (userResult.rows.length > 0) {
            await pool.query(
                'INSERT INTO notifications (user_id, title, message, type) VALUES ($1, $2, $3, $4)',
                [userResult.rows[0].id, 'Уведомление', message, 'system']
            );
        }
    } catch (error) {
        console.error('Notification error:', error);
    }
}

// Helper: Calculate points
function calculatePoints(amount, multiplier = 1) {
    const pointsPerRuble = 1; // Can be loaded from settings
    return Math.floor(amount * pointsPerRuble * multiplier);
}

// ==================== BOT COMMANDS ====================

bot.onText(/\/start/, async (msg) => {
    const chatId = msg.chat.id;
    const userId = msg.from.id;
    const username = msg.from.username || '';
    const firstName = msg.from.first_name || '';
    const lastName = msg.from.last_name || '';

    try {
        await pool.query(`
            INSERT INTO users (telegram_id, username, first_name, last_name, points, role)
            VALUES ($1, $2, $3, $4, 0, 'client')
            ON CONFLICT (telegram_id) DO UPDATE 
            SET username = $2, first_name = $3, last_name = $4, last_login = NOW()
        `, [userId, username, firstName, lastName]);

        // Check for registration bonus
        const bonusPromo = await pool.query(
            "SELECT * FROM promotions WHERE applicable_to = 'all' AND type = 'bonus' AND is_active = true AND NOW() BETWEEN start_date AND end_date LIMIT 1"
        );
        
        if (bonusPromo.rows.length > 0) {
            const bonus = bonusPromo.rows[0].bonus_points || 50;
            await pool.query('UPDATE users SET points = points + $1 WHERE telegram_id = $2', [bonus, userId]);
        }

        const webAppUrl = process.env.WEB_APP_URL || `https://${process.env.RENDER_EXTERNAL_HOSTNAME}`;

        bot.sendMessage(chatId, 
            `🎉 *Добро пожаловать в Vape Loyalty!*\n\n` +
            `💰 Зарабатывайте баллы за покупки\n` +
            `🎁 Обменивайте на подарки\n` +
            `♻️ Сдавайте устройства на утилизацию\n` +
            `🔥 Участвуйте в акциях\n\n` +
            `Откройте приложение чтобы начать!`,
            {
                parse_mode: 'Markdown',
                reply_markup: {
                    inline_keyboard: [
                        [{ text: '🚀 Открыть приложение', web_app: { url: webAppUrl } }],
                        [{ text: '💰 Баланс', callback_data: 'balance' }, { text: '🎁 Награды', callback_data: 'rewards' }],
                        [{ text: '📊 Статистика', callback_data: 'stats' }, { text: '🔥 Акции', callback_data: 'promotions' }]
                    ]
                }
            }
        );
    } catch (error) {
        console.error('Error in /start:', error);
    }
});

bot.on('callback_query', async (query) => {
    const chatId = query.message.chat.id;
    const userId = query.from.id;

    try {
        if (query.data === 'balance') {
            const result = await pool.query('SELECT points FROM users WHERE telegram_id = $1', [userId]);
            const points = result.rows[0]?.points || 0;
            bot.answerCallbackQuery(query.id, { text: `💰 Ваш баланс: ${points} баллов`, show_alert: true });
        } 
        else if (query.data === 'rewards') {
            const result = await pool.query('SELECT * FROM rewards WHERE is_active = true ORDER BY points_cost LIMIT 5');
            let message = '🎁 *Топ-5 наград:*\n\n';
            result.rows.forEach(reward => {
                message += `• ${reward.title} — ${reward.points_cost} баллов\n`;
            });
            message += '\n📱 Откройте приложение для полного каталога';
            bot.sendMessage(chatId, message, { parse_mode: 'Markdown' });
        }
        else if (query.data === 'stats') {
            const stats = await pool.query(`
                SELECT 
                    u.points,
                    COALESCE(SUM(CASE WHEN t.points > 0 THEN t.points ELSE 0 END), 0) as total_earned,
                    COUNT(DISTINCT t.id) as transactions_count,
                    COUNT(DISTINCT d.id) as devices_count,
                    COUNT(DISTINCT rr.id) as rewards_count
                FROM users u
                LEFT JOIN transactions t ON u.id = t.user_id
                LEFT JOIN devices d ON u.id = d.user_id
                LEFT JOIN reward_redemptions rr ON u.id = rr.user_id AND rr.status = 'completed'
                WHERE u.telegram_id = $1
                GROUP BY u.id, u.points
            `, [userId]);
            
            const stat = stats.rows[0] || {};
            const message = 
                `📊 *Ваша статистика:*\n\n` +
                `💰 Текущий баланс: *${stat.points || 0}* баллов\n` +
                `📈 Всего заработано: *${stat.total_earned || 0}* баллов\n` +
                `🛒 Транзакций: *${stat.transactions_count || 0}*\n` +
                `♻️ Устройств сдано: *${stat.devices_count || 0}*\n` +
                `🎁 Получено наград: *${stat.rewards_count || 0}*`;
            
            bot.sendMessage(chatId, message, { parse_mode: 'Markdown' });
        }
        else if (query.data === 'promotions') {
            const promos = await pool.query(
                'SELECT * FROM promotions WHERE is_active = true AND NOW() BETWEEN start_date AND end_date ORDER BY created_at DESC LIMIT 3'
            );
            
            if (promos.rows.length === 0) {
                bot.sendMessage(chatId, '🔥 Пока нет активных акций. Следите за обновлениями!');
            } else {
                let message = '🔥 *Активные акции:*\n\n';
                promos.rows.forEach(promo => {
                    message += `*${promo.title}*\n${promo.description}\n\n`;
                });
                bot.sendMessage(chatId, message, { parse_mode: 'Markdown' });
            }
        }
    } catch (error) {
        console.error('Callback error:', error);
        bot.answerCallbackQuery(query.id, { text: '❌ Ошибка' });
    }
});

// ==================== API: HEALTH ====================

app.get('/health', async (req, res) => {
    try {
        await pool.query('SELECT 1');
        res.json({ status: 'ok', database: true, timestamp: new Date() });
    } catch (error) {
        res.json({ status: 'error', database: false, error: error.message });
    }
});

// ==================== API: USER ====================

app.get('/api/user/:telegramId', async (req, res) => {
    try {
        const result = await pool.query('SELECT * FROM users WHERE telegram_id = $1', [req.params.telegramId]);
        if (result.rows.length === 0) {
            return res.status(404).json({ error: 'User not found' });
        }
        res.json(result.rows[0]);
    } catch (error) {
        console.error('Get user error:', error);
        res.status(500).json({ error: 'Server error' });
    }
});

app.post('/api/user/register', async (req, res) => {
    try {
        const { telegram_id, phone, email, first_name, last_name, username } = req.body;
        
        const result = await pool.query(`
            INSERT INTO users (telegram_id, phone, email, first_name, last_name, username, points, role)
            VALUES ($1, $2, $3, $4, $5, $6, 0, 'client')
            ON CONFLICT (telegram_id) 
            DO UPDATE SET phone = $2, email = $3, first_name = $4, last_name = $5, username = $6, updated_at = NOW()
            RETURNING *
        `, [telegram_id, phone, email, first_name, last_name, username]);

        await sendNotification(telegram_id, '✅ Регистрация завершена! Добро пожаловать в программу лояльности!');

        res.json(result.rows[0]);
    } catch (error) {
        console.error('Register error:', error);
        res.status(500).json({ error: 'Server error' });
    }
});

app.put('/api/user/:telegramId', async (req, res) => {
    try {
        const { phone, email } = req.body;
        const result = await pool.query(
            'UPDATE users SET phone = $1, email = $2, updated_at = NOW() WHERE telegram_id = $3 RETURNING *',
            [phone, email, req.params.telegramId]
        );
        res.json(result.rows[0]);
    } catch (error) {
        console.error('Update user error:', error);
        res.status(500).json({ error: 'Server error' });
    }
});

// ==================== API: REWARDS ====================

app.get('/api/rewards', async (req, res) => {
    try {
        const { category } = req.query;
        let query = 'SELECT * FROM rewards WHERE is_active = true';
        const params = [];
        
        if (category && category !== 'all') {
            query += ' AND category = $1';
            params.push(category);
        }
        
        query += ' ORDER BY points_cost';
        
        const result = await pool.query(query, params);
        res.json(result.rows);
    } catch (error) {
        console.error('Get rewards error:', error);
        res.status(500).json({ error: 'Server error' });
    }
});

app.post('/api/rewards/exchange', async (req, res) => {
    const client = await pool.connect();
    try {
        const { telegram_id, reward_id } = req.body;

        await client.query('BEGIN');

        const userResult = await client.query('SELECT * FROM users WHERE telegram_id = $1', [telegram_id]);
        if (userResult.rows.length === 0) throw new Error('User not found');
        const user = userResult.rows[0];

        const rewardResult = await client.query('SELECT * FROM rewards WHERE id = $1 AND is_active = true', [reward_id]);
        if (rewardResult.rows.length === 0) throw new Error('Reward not found');
        const reward = rewardResult.rows[0];

        if (user.points < reward.points_cost) throw new Error('Insufficient points');
        if (reward.available_quantity !== null && reward.available_quantity <= 0) throw new Error('Out of stock');

        const qrCode = `REWARD_${uuidv4()}`;
        const expiresAt = new Date(Date.now() + 72 * 60 * 60 * 1000); // 72 hours

        await client.query(`
            INSERT INTO reward_redemptions (user_id, reward_id, qr_code, points_spent, status, expires_at)
            VALUES ($1, $2, $3, $4, 'pending', $5)
        `, [user.id, reward_id, qrCode, reward.points_cost, expiresAt]);

        await client.query('UPDATE users SET points = points - $1, updated_at = NOW() WHERE id = $2', [reward.points_cost, user.id]);

        await client.query(`
            INSERT INTO transactions (user_id, type, points, description)
            VALUES ($1, 'reward_exchange', $2, $3)
        `, [user.id, -reward.points_cost, `Обмен на: ${reward.title}`]);

        await client.query('COMMIT');

        await sendNotification(telegram_id, 
            `✅ Награда получена!\n\n` +
            `🎁 ${reward.title}\n` +
            `💰 Списано: ${reward.points_cost} баллов\n` +
            `⏰ Действует до: ${expiresAt.toLocaleDateString('ru-RU')}\n\n` +
            `Покажите QR-код кассиру для получения награды.`
        );

        const qrImage = await QRCode.toDataURL(qrCode);
        
        res.json({ 
            success: true,
            qr_code: qrCode,
            qr_image: qrImage,
            expires_at: expiresAt,
            new_balance: user.points - reward.points_cost
        });

    } catch (error) {
        await client.query('ROLLBACK');
        console.error('Exchange error:', error);
        res.status(400).json({ error: error.message });
    } finally {
        client.release();
    }
});

// ==================== API: TRANSACTIONS ====================

app.get('/api/transactions/:telegramId', async (req, res) => {
    try {
        const result = await pool.query(`
            SELECT t.*, s.name as store_name, s.city as store_city
            FROM transactions t
            LEFT JOIN stores s ON t.store_id = s.id
            JOIN users u ON t.user_id = u.id
            WHERE u.telegram_id = $1
            ORDER BY t.created_at DESC
            LIMIT 100
        `, [req.params.telegramId]);
        res.json(result.rows);
    } catch (error) {
        console.error('Get transactions error:', error);
        res.status(500).json({ error: 'Server error' });
    }
});

// ==================== API: STORES ====================

app.get('/api/stores', async (req, res) => {
    try {
        const result = await pool.query('SELECT * FROM stores WHERE is_active = true ORDER BY city, name');
        res.json(result.rows);
    } catch (error) {
        console.error('Get stores error:', error);
        res.status(500).json({ error: 'Server error' });
    }
});

app.get('/api/stores/:id/stats', async (req, res) => {
    try {
        const result = await pool.query('SELECT * FROM store_statistics WHERE id = $1', [req.params.id]);
        res.json(result.rows[0] || {});
    } catch (error) {
        console.error('Get store stats error:', error);
        res.status(500).json({ error: 'Server error' });
    }
});

// ==================== API: CASHIER ====================

app.post('/api/cashier/add-purchase', async (req, res) => {
    const client = await pool.connect();
    try {
        const { telegram_id, amount, receipt_number, store_id, cashier_telegram_id } = req.body;

        if (!amount || amount <= 0) throw new Error('Invalid amount');

        await client.query('BEGIN');

        const userResult = await client.query('SELECT * FROM users WHERE telegram_id = $1', [telegram_id]);
        if (userResult.rows.length === 0) throw new Error('User not found');
        const user = userResult.rows[0];

        const cashierResult = await client.query('SELECT * FROM users WHERE telegram_id = $1', [cashier_telegram_id]);
        const cashier = cashierResult.rows[0];

        // Check for active promotions
        let multiplier = 1;
        const promoResult = await client.query(
            "SELECT * FROM promotions WHERE applicable_to IN ('all', 'first_purchase') AND type = 'multiplier' AND is_active = true AND NOW() BETWEEN start_date AND end_date ORDER BY multiplier DESC LIMIT 1"
        );
        if (promoResult.rows.length > 0) {
            multiplier = parseFloat(promoResult.rows[0].multiplier);
        }

        const points = calculatePoints(amount, multiplier);

        await client.query('UPDATE users SET points = points + $1, updated_at = NOW() WHERE id = $2', [points, user.id]);

        await client.query(`
            INSERT INTO transactions (user_id, store_id, type, points, amount, description, receipt_number, cashier_id)
            VALUES ($1, $2, 'purchase', $3, $4, $5, $6, $7)
        `, [user.id, store_id, points, amount, `Покупка на сумму ${amount}₽`, receipt_number, cashier?.id]);

        await client.query('COMMIT');

        await sendNotification(telegram_id, 
            `🎉 Начислено ${points} баллов!\n\n` +
            `💳 Покупка: ${amount}₽\n` +
            `📄 Чек: ${receipt_number}\n` +
            `💰 Ваш баланс: ${user.points + points} баллов` +
            (multiplier > 1 ? `\n🔥 Акция: x${multiplier}` : '')
        );

        res.json({ 
            success: true,
            points_added: points,
            new_balance: user.points + points,
            multiplier: multiplier
        });

    } catch (error) {
        await client.query('ROLLBACK');
        console.error('Add purchase error:', error);
        res.status(400).json({ error: error.message });
    } finally {
        client.release();
    }
});

app.post('/api/cashier/accept-device', upload.single('photo'), async (req, res) => {
    const client = await pool.connect();
    try {
        const { telegram_id, device_type, brand, model, store_id, cashier_telegram_id } = req.body;
        const photo = req.file;

        await client.query('BEGIN');

        const userResult = await client.query('SELECT * FROM users WHERE telegram_id = $1', [telegram_id]);
        if (userResult.rows.length === 0) throw new Error('User not found');
        const user = userResult.rows[0];

        const cashierResult = await client.query('SELECT * FROM users WHERE telegram_id = $1', [cashier_telegram_id]);

        // Check for device return promotion
        let multiplier = 1;
        const promoResult = await client.query(
            "SELECT * FROM promotions WHERE applicable_to = 'device_return' AND type = 'multiplier' AND is_active = true AND NOW() BETWEEN start_date AND end_date ORDER BY multiplier DESC LIMIT 1"
        );
        if (promoResult.rows.length > 0) {
            multiplier = parseFloat(promoResult.rows[0].multiplier);
        }

        const basePoints = 50;
        const points = Math.floor(basePoints * multiplier);

        const photoUrl = photo ? `data:${photo.mimetype};base64,${photo.buffer.toString('base64')}` : null;

        await client.query(`
            INSERT INTO devices (user_id, store_id, device_type, brand, model, points_earned, photo_url, status, cashier_id)
            VALUES ($1, $2, $3, $4, $5, $6, $7, 'received', $8)
        `, [user.id, store_id, device_type, brand, model, points, photoUrl, cashierResult.rows[0]?.id]);

        await client.query('UPDATE users SET points = points + $1, updated_at = NOW() WHERE id = $2', [points, user.id]);

        await client.query(`
            INSERT INTO transactions (user_id, store_id, type, points, description)
            VALUES ($1, $2, 'device_return', $3, $4)
        `, [user.id, store_id, points, `Сдача устройства: ${brand} ${device_type}`]);

        await client.query('COMMIT');

        await sendNotification(telegram_id, 
            `♻️ Устройство принято!\n\n` +
            `📱 ${brand} ${device_type}\n` +
            `✅ Начислено: ${points} баллов\n` +
            `💰 Ваш баланс: ${user.points + points} баллов` +
            (multiplier > 1 ? `\n🔥 Акция: x${multiplier}` : '')
        );

        res.json({ 
            success: true,
            points_added: points,
            new_balance: user.points + points,
            multiplier: multiplier
        });

    } catch (error) {
        await client.query('ROLLBACK');
        console.error('Accept device error:', error);
        res.status(400).json({ error: error.message });
    } finally {
        client.release();
    }
});

app.post('/api/cashier/redeem-reward', async (req, res) => {
    const client = await pool.connect();
    try {
        const { qr_code, cashier_telegram_id, store_id } = req.body;

        await client.query('BEGIN');

        const result = await client.query(`
            SELECT rr.*, r.title, u.telegram_id, rr.expires_at
            FROM reward_redemptions rr
            JOIN rewards r ON rr.reward_id = r.id
            JOIN users u ON rr.user_id = u.id
            WHERE rr.qr_code = $1 AND rr.status = 'pending'
        `, [qr_code]);

        if (result.rows.length === 0) throw new Error('Invalid or already used QR code');

        const redemption = result.rows[0];

        if (new Date() > new Date(redemption.expires_at)) throw new Error('QR code expired');

        const cashierResult = await client.query('SELECT id FROM users WHERE telegram_id = $1', [cashier_telegram_id]);

        await client.query(`
            UPDATE reward_redemptions 
            SET status = 'completed', redeemed_at = NOW(), cashier_id = $1, store_id = $2
            WHERE qr_code = $3
        `, [cashierResult.rows[0]?.id, store_id, qr_code]);

        await client.query('COMMIT');

        await sendNotification(redemption.telegram_id, 
            `✅ Награда выдана!\n\n` +
            `🎁 ${redemption.title}\n\n` +
            `Спасибо за участие в программе лояльности!`
        );

        res.json({ 
            success: true,
            reward: redemption.title,
            message: 'Reward redeemed successfully'
        });

    } catch (error) {
        await client.query('ROLLBACK');
        console.error('Redeem error:', error);
        res.status(400).json({ error: error.message });
    } finally {
        client.release();
    }
});

// ==================== API: ADMIN ====================

app.get('/api/admin/stats', async (req, res) => {
    try {
        const overview = await pool.query(`
            SELECT 
                (SELECT COUNT(*) FROM users WHERE role = 'client') as total_users,
                (SELECT COUNT(*) FROM users WHERE role = 'client' AND created_at >= NOW() - INTERVAL '30 days') as new_users_month,
                (SELECT COUNT(*) FROM devices) as total_devices,
                (SELECT COUNT(*) FROM transactions WHERE type = 'purchase') as total_purchases,
                (SELECT COUNT(*) FROM reward_redemptions WHERE status = 'completed') as total_rewards_redeemed,
                (SELECT COALESCE(SUM(points), 0) FROM transactions WHERE points > 0) as total_points_earned,
                (SELECT COALESCE(SUM(ABS(points)), 0) FROM transactions WHERE points < 0) as total_points_spent,
                (SELECT COALESCE(SUM(amount), 0) FROM transactions WHERE amount IS NOT NULL) as total_revenue
        `);

        const devicesByType = await pool.query(`
            SELECT device_type, brand, COUNT(*) as count, SUM(points_earned) as total_points
            FROM devices
            GROUP BY device_type, brand
            ORDER BY count DESC
            LIMIT 10
        `);

        const topUsers = await pool.query(`
            SELECT * FROM user_statistics 
            ORDER BY total_earned DESC
            LIMIT 10
        `);

        const storeStats = await pool.query('SELECT * FROM store_statistics ORDER BY total_transactions DESC');

        const recentActivity = await pool.query(`
            SELECT t.*, u.first_name, u.last_name, s.name as store_name
            FROM transactions t
            JOIN users u ON t.user_id = u.id
            LEFT JOIN stores s ON t.store_id = s.id
            ORDER BY t.created_at DESC
            LIMIT 20
        `);

        res.json({
            overview: overview.rows[0],
            devices_by_type: devicesByType.rows,
            top_users: topUsers.rows,
            store_stats: storeStats.rows,
            recent_activity: recentActivity.rows
        });
    } catch (error) {
        console.error('Admin stats error:', error);
        res.status(500).json({ error: 'Server error' });
    }
});

app.get('/api/admin/export', async (req, res) => {
    try {
        const { type, format } = req.query;

        if (format === 'excel') {
            const workbook = new ExcelJS.Workbook();
            const worksheet = workbook.addWorksheet('Отчёт');

            if (type === 'users') {
                const users = await pool.query('SELECT * FROM user_statistics ORDER BY total_earned DESC');
                
                worksheet.columns = [
                    { header: 'ID', key: 'id', width: 10 },
                    { header: 'Имя', key: 'first_name', width: 20 },
                    { header: 'Фамилия', key: 'last_name', width: 20 },
                    { header: 'Баллы', key: 'points', width: 15 },
                    { header: 'Заработано', key: 'total_earned', width: 15 },
                    { header: 'Потрачено', key: 'total_spent', width: 15 },
                    { header: 'Транзакций', key: 'total_transactions', width: 15 },
                    { header: 'Устройств', key: 'devices_returned', width: 15 },
                ];

                users.rows.forEach(user => {
                    worksheet.addRow(user);
                });
            } else if (type === 'devices') {
                const devices = await pool.query(`
                    SELECT d.*, u.first_name, u.last_name, s.name as store_name
                    FROM devices d
                    JOIN users u ON d.user_id = u.id
                    LEFT JOIN stores s ON d.store_id = s.id
                    ORDER BY d.created_at DESC
                `);
                
                worksheet.columns = [
                    { header: 'ID', key: 'id', width: 10 },
                    { header: 'Пользователь', key: 'first_name', width: 20 },
                    { header: 'Тип', key: 'device_type', width: 20 },
                    { header: 'Бренд', key: 'brand', width: 20 },
                    { header: 'Модель', key: 'model', width: 20 },
                    { header: 'Баллы', key: 'points_earned', width: 15 },
                    { header: 'Магазин', key: 'store_name', width: 25 },
                    { header: 'Дата', key: 'created_at', width: 20 },
                ];

                devices.rows.forEach(device => {
                    worksheet.addRow(device);
                });
            }

            res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
            res.setHeader('Content-Disposition', `attachment; filename=report_${type}_${Date.now()}.xlsx`);

            await workbook.xlsx.write(res);
            res.end();
        } else {
            res.status(400).json({ error: 'Invalid format' });
        }
    } catch (error) {
        console.error('Export error:', error);
        res.status(500).json({ error: 'Server error' });
    }
});

// CRUD Rewards
app.post('/api/admin/rewards', async (req, res) => {
    try {
        const { title, description, points_cost, category, stock_quantity, terms } = req.body;
        
        const result = await pool.query(`
            INSERT INTO rewards (title, description, points_cost, category, stock_quantity, available_quantity, terms, is_active)
            VALUES ($1, $2, $3, $4, $5, $5, $6, true)
            RETURNING *
        `, [title, description, points_cost, category, stock_quantity, terms]);

        res.json(result.rows[0]);
    } catch (error) {
        console.error('Create reward error:', error);
        res.status(500).json({ error: 'Server error' });
    }
});

app.put('/api/admin/rewards/:id', async (req, res) => {
    try {
        const { title, description, points_cost, category, stock_quantity, available_quantity, terms, is_active } = req.body;
        
        const result = await pool.query(`
            UPDATE rewards 
            SET title = $1, description = $2, points_cost = $3, category = $4, 
                stock_quantity = $5, available_quantity = $6, terms = $7, is_active = $8, updated_at = NOW()
            WHERE id = $9
            RETURNING *
        `, [title, description, points_cost, category, stock_quantity, available_quantity, terms, is_active, req.params.id]);

        res.json(result.rows[0]);
    } catch (error) {
        console.error('Update reward error:', error);
        res.status(500).json({ error: 'Server error' });
    }
});

app.delete('/api/admin/rewards/:id', async (req, res) => {
    try {
        await pool.query('UPDATE rewards SET is_active = false WHERE id = $1', [req.params.id]);
        res.json({ message: 'Reward deactivated' });
    } catch (error) {
        console.error('Delete reward error:', error);
        res.status(500).json({ error: 'Server error' });
    }
});

// CRUD Promotions
app.get('/api/promotions', async (req, res) => {
    try {
        const result = await pool.query(
            'SELECT * FROM promotions WHERE is_active = true AND NOW() BETWEEN start_date AND end_date ORDER BY created_at DESC'
        );
        res.json(result.rows);
    } catch (error) {
        console.error('Get promotions error:', error);
        res.status(500).json({ error: 'Server error' });
    }
});

app.post('/api/admin/promotions', async (req, res) => {
    try {
        const { title, description, type, multiplier, bonus_points, start_date, end_date, applicable_to, store_id } = req.body;
        
        const result = await pool.query(`
            INSERT INTO promotions (title, description, type, multiplier, bonus_points, start_date, end_date, applicable_to, store_id, is_active)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, true)
            RETURNING *
        `, [title, description, type, multiplier, bonus_points, start_date, end_date, applicable_to, store_id]);

        res.json(result.rows[0]);
    } catch (error) {
        console.error('Create promotion error:', error);
        res.status(500).json({ error: 'Server error' });
    }
});

// ==================== SERVE PAGES ====================

app.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.get('/cashier', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'cashier', 'index.html'));
});

app.get('/admin', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'admin', 'index.html'));
});

// ==================== START SERVER ====================

app.listen(PORT, () => {
    console.log(`🚀 Сервер запущен на порту ${PORT}`);
    console.log(`📱 Mini App готов к работе`);
    console.log(`💼 Панель кассира: /cashier`);
    console.log(`👨‍💼 Админ-панель: /admin`);
});
