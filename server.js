const express = require('express');
const sqlite3 = require('sqlite3').verbose();
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const session = require('express-session');

// NEW: Import HTTP and Socket.IO
const http = require('http');
const { Server } = require("socket.io");

const app = express();
// NEW: Wrap the Express app with an HTTP server, then attach Socket.IO
const server = http.createServer(app);
const io = new Server(server);

const port = 3000;

const uploadDir = './public/uploads';
if (!fs.existsSync(uploadDir)){ fs.mkdirSync(uploadDir, { recursive: true }); }

const storage = multer.diskStorage({
    destination: './public/uploads/',
    filename: function(req, file, cb) { cb(null, 'item-' + Date.now() + path.extname(file.originalname)); }
});
const upload = multer({ storage: storage });

app.use(express.urlencoded({ extended: true }));
app.use(express.static('public'));

app.use(session({
    secret: 'cansys-super-secret-key-2026',
    resave: false,
    saveUninitialized: false
}));

function requireLogin(req, res, next) {
    if (req.session.loggedIn) next();
    else res.redirect('/login');
}

const db = new sqlite3.Database('./cansys.db', (err) => {
    if (err) console.error("Database error:", err.message);
});

db.serialize(() => {
    db.run(`CREATE TABLE IF NOT EXISTS menu_items (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, price REAL NOT NULL, stock_status TEXT NOT NULL, image_url TEXT)`);
    db.run(`CREATE TABLE IF NOT EXISTS orders (id INTEGER PRIMARY KEY AUTOINCREMENT, customer_name TEXT NOT NULL, items_ordered TEXT NOT NULL, total_price REAL NOT NULL, status TEXT DEFAULT 'Pending')`);
});

app.set('view engine', 'ejs');

// --- ROUTES ---

app.get('/', (req, res) => {
    db.all("SELECT * FROM menu_items", [], (err, rows) => {
        if (err) return res.status(500).send("Database error");
        res.render('index', { appName: 'CANSYS Smart Canteen', menu: rows });
    });
});

app.post('/checkout', (req, res) => {
    const formData = req.body; 
    db.all("SELECT * FROM menu_items", [], (err, menuItems) => {
        let total = 0;
        let orderedItemsList = [];
        menuItems.forEach(item => {
            const qty = parseInt(formData['quantity_' + item.id]) || 0;
            if (qty > 0 && item.stock_status === 'Available') {
                total += (qty * item.price);
                orderedItemsList.push(`${qty}x ${item.name}`);
            }
        });
        if (total === 0) return res.send("<h3>Cart empty!</h3><a href='/'>Go back</a>");
        const itemsString = orderedItemsList.join(', ');
        db.run(`INSERT INTO orders (customer_name, items_ordered, total_price) VALUES (?, ?, ?)`, 
            [formData.customer_name, itemsString, total], 
            function(err) {
                // NEW: Tell the kitchen a new order arrived instantly!
                io.emit('kitchen_refresh');
                res.render('receipt', { orderId: this.lastID, name: formData.customer_name, items: itemsString, total: total });
            }
        );
    });
});

app.get('/login', (req, res) => res.render('login', { error: null }));
app.post('/login', (req, res) => {
    const { username, password } = req.body;
    if (username === 'admin' && password === 'cansys2026') { req.session.loggedIn = true; res.redirect('/admin'); } 
    else { res.render('login', { error: 'Invalid ID or Password' }); }
});
app.get('/logout', (req, res) => { req.session.destroy(); res.redirect('/'); });

app.get('/admin', requireLogin, (req, res) => {
    db.all("SELECT * FROM menu_items", [], (err, rows) => res.render('admin', { menu: rows }));
});

app.post('/admin/add', requireLogin, upload.single('image'), (req, res) => {
    const { name, price } = req.body;
    const stock_status = req.body.stock_status === 'on' ? 'Available' : 'Out of Stock';
    const imageUrl = req.file ? '/uploads/' + req.file.filename : null;
    db.run(`INSERT INTO menu_items (name, price, stock_status, image_url) VALUES (?, ?, ?, ?)`, 
        [name, price, stock_status, imageUrl], (err) => res.redirect('/admin')
    );
});

app.post('/admin/update-status', requireLogin, (req, res) => {
    const { id, stock_status } = req.body;
    db.run(`UPDATE menu_items SET stock_status = ? WHERE id = ?`, [stock_status, id], (err) => {
        // NEW: Tell all student screens to lock/unlock this item instantly!
        io.emit('stock_changed', { id: id, status: stock_status });
        res.redirect('/admin');
    });
});

app.post('/admin/delete', requireLogin, (req, res) => {
    const { id } = req.body;
    db.run(`DELETE FROM menu_items WHERE id = ?`, id, (err) => res.redirect('/admin'));
});

app.get('/kitchen', requireLogin, (req, res) => {
    db.all("SELECT * FROM orders WHERE status != 'Completed' ORDER BY id ASC", [], (err, rows) => res.render('kitchen', { orders: rows }));
});

app.post('/kitchen/update', requireLogin, (req, res) => {
    const { id, status } = req.body;
    db.run(`UPDATE orders SET status = ? WHERE id = ?`, [status, id], (err) => {
        io.emit('kitchen_refresh'); // Keep all kitchen screens synced
        res.redirect('/kitchen');
    });
});

// NEW: Use server.listen instead of app.listen so WebSockets work
server.listen(port, () => console.log(`CANSYS running at http://localhost:${port}`));
