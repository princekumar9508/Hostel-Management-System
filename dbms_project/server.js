const express = require('express');
const cors = require('cors');
const path = require('path');
const db = require('./database');

const app = express();
const PORT = 3000;

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// ============================================================
// DASHBOARD — Aggregate queries (COUNT, SUM, AVG, GROUP BY)
// ============================================================

app.get('/api/dashboard', (req, res) => {
    try {
        const totalStudents = db.prepare('SELECT COUNT(*) as count FROM students WHERE status = ?').get('Active').count;
        const totalRooms = db.prepare('SELECT COUNT(*) as count FROM rooms').get().count;
        const availableRooms = db.prepare('SELECT COUNT(*) as count FROM rooms WHERE status = ?').get('Available').count;
        const totalRevenue = db.prepare("SELECT COALESCE(SUM(amount), 0) as total FROM fees WHERE status = 'Paid'").get().total;
        const pendingDues = db.prepare("SELECT COALESCE(SUM(amount), 0) as total FROM fees WHERE status IN ('Pending', 'Overdue')").get().total;
        const openComplaints = db.prepare("SELECT COUNT(*) as count FROM complaints WHERE status IN ('Open', 'In Progress')").get().count;
        const avgRent = db.prepare('SELECT COALESCE(AVG(rent_per_month), 0) as avg FROM rooms').get().avg;
        const occupancyRate = db.prepare('SELECT COALESCE(SUM(current_occupancy) * 100.0 / SUM(capacity), 0) as rate FROM rooms').get().rate;

        // GROUP BY — complaints by category
        const complaintsByCategory = db.prepare(`
      SELECT category, COUNT(*) as count 
      FROM complaints 
      GROUP BY category 
      ORDER BY count DESC
    `).all();

        // GROUP BY — students by course
        const studentsByCourse = db.prepare(`
      SELECT course, COUNT(*) as count 
      FROM students 
      WHERE status = 'Active'
      GROUP BY course 
      ORDER BY count DESC 
      LIMIT 5
    `).all();

        // Recent activities (UNION + ORDER BY)
        const recentActivity = db.prepare(`
      SELECT 'New Student' as type, name as detail, join_date as date FROM students ORDER BY created_at DESC LIMIT 3
    `).all();

        // Fee collection by month (GROUP BY + aggregate)
        const feeByType = db.prepare(`
      SELECT fee_type, 
        SUM(CASE WHEN status = 'Paid' THEN amount ELSE 0 END) as collected,
        SUM(CASE WHEN status != 'Paid' THEN amount ELSE 0 END) as pending
      FROM fees
      GROUP BY fee_type
    `).all();

        res.json({
            totalStudents, totalRooms, availableRooms, totalRevenue,
            pendingDues, openComplaints, avgRent: Math.round(avgRent),
            occupancyRate: Math.round(occupancyRate * 10) / 10,
            complaintsByCategory, studentsByCourse, recentActivity, feeByType
        });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// ============================================================
// STUDENTS — Full CRUD with JOINs and Subqueries
// ============================================================

// READ — Uses VIEW (student_details_view) with JOIN
app.get('/api/students', (req, res) => {
    try {
        const { search, status } = req.query;
        let query = 'SELECT * FROM student_details_view WHERE 1=1';
        const params = [];

        if (search) {
            query += ' AND (name LIKE ? OR email LIKE ? OR course LIKE ?)';
            params.push(`%${search}%`, `%${search}%`, `%${search}%`);
        }
        if (status) {
            query += ' AND student_status = ?';
            params.push(status);
        }
        query += ' ORDER BY id DESC';

        const students = db.prepare(query).all(...params);
        res.json(students);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// READ single
app.get('/api/students/:id', (req, res) => {
    try {
        const student = db.prepare('SELECT * FROM student_details_view WHERE id = ?').get(req.params.id);
        if (!student) return res.status(404).json({ error: 'Student not found' });
        res.json(student);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// CREATE — INSERT with validation
app.post('/api/students', (req, res) => {
    try {
        const { name, email, phone, gender, age, course, year, room_id, guardian_name, guardian_phone, address } = req.body;

        // Subquery: check room capacity
        if (room_id) {
            const room = db.prepare('SELECT capacity, current_occupancy FROM rooms WHERE id = ?').get(room_id);
            if (!room) return res.status(400).json({ error: 'Room not found' });
            if (room.current_occupancy >= room.capacity) return res.status(400).json({ error: 'Room is full' });
        }

        const result = db.prepare(`
      INSERT INTO students (name, email, phone, gender, age, course, year, room_id, guardian_name, guardian_phone, address)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(name, email, phone, gender, age, course, year, room_id || null, guardian_name, guardian_phone, address);

        // Manually update occupancy since INSERT trigger isn't defined (only UPDATE trigger)
        if (room_id) {
            db.prepare('UPDATE rooms SET current_occupancy = current_occupancy + 1 WHERE id = ?').run(room_id);
            db.prepare("UPDATE rooms SET status = CASE WHEN current_occupancy >= capacity THEN 'Full' ELSE 'Available' END WHERE id = ?").run(room_id);
        }

        res.status(201).json({ id: result.lastInsertRowid, message: 'Student added successfully' });
    } catch (err) {
        if (err.message.includes('UNIQUE constraint')) {
            return res.status(400).json({ error: 'Email already exists' });
        }
        res.status(500).json({ error: err.message });
    }
});

// UPDATE
app.put('/api/students/:id', (req, res) => {
    try {
        const { name, email, phone, gender, age, course, year, room_id, guardian_name, guardian_phone, address, status } = req.body;
        const existing = db.prepare('SELECT * FROM students WHERE id = ?').get(req.params.id);
        if (!existing) return res.status(404).json({ error: 'Student not found' });

        // Check new room capacity if room changed
        if (room_id && room_id !== existing.room_id) {
            const room = db.prepare('SELECT capacity, current_occupancy FROM rooms WHERE id = ?').get(room_id);
            if (!room) return res.status(400).json({ error: 'Room not found' });
            if (room.current_occupancy >= room.capacity) return res.status(400).json({ error: 'Room is full' });
        }

        db.prepare(`
      UPDATE students SET name=?, email=?, phone=?, gender=?, age=?, course=?, year=?, room_id=?, 
      guardian_name=?, guardian_phone=?, address=?, status=? WHERE id=?
    `).run(name, email, phone, gender, age, course, year, room_id || null, guardian_name, guardian_phone, address, status || 'Active', req.params.id);

        res.json({ message: 'Student updated successfully' });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// DELETE
app.delete('/api/students/:id', (req, res) => {
    try {
        const student = db.prepare('SELECT * FROM students WHERE id = ?').get(req.params.id);
        if (!student) return res.status(404).json({ error: 'Student not found' });

        db.prepare('DELETE FROM students WHERE id = ?').run(req.params.id);
        res.json({ message: 'Student deleted successfully' });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// ============================================================
// ROOMS — CRUD with Subqueries & HAVING
// ============================================================

app.get('/api/rooms', (req, res) => {
    try {
        const { hostel_id, status, type } = req.query;
        let query = 'SELECT * FROM room_occupancy_view WHERE 1=1';
        const params = [];

        if (hostel_id) { query += ' AND id IN (SELECT id FROM rooms WHERE hostel_id = ?)'; params.push(hostel_id); }
        if (status) { query += ' AND status = ?'; params.push(status); }
        if (type) { query += ' AND room_type = ?'; params.push(type); }
        query += ' ORDER BY hostel_name, room_number';

        res.json(db.prepare(query).all(...params));
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.post('/api/rooms', (req, res) => {
    try {
        const { room_number, hostel_id, room_type, capacity, floor, has_ac, has_wifi, rent_per_month } = req.body;
        const result = db.prepare(`
      INSERT INTO rooms (room_number, hostel_id, room_type, capacity, floor, has_ac, has_wifi, rent_per_month)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(room_number, hostel_id, room_type, capacity, floor, has_ac ? 1 : 0, has_wifi ? 1 : 0, rent_per_month);

        db.prepare('UPDATE hostels SET total_rooms = total_rooms + 1 WHERE id = ?').run(hostel_id);
        res.status(201).json({ id: result.lastInsertRowid, message: 'Room added successfully' });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.put('/api/rooms/:id', (req, res) => {
    try {
        const { room_number, room_type, capacity, floor, has_ac, has_wifi, rent_per_month, status } = req.body;
        db.prepare(`
      UPDATE rooms SET room_number=?, room_type=?, capacity=?, floor=?, has_ac=?, has_wifi=?, rent_per_month=?, status=?
      WHERE id=?
    `).run(room_number, room_type, capacity, floor, has_ac ? 1 : 0, has_wifi ? 1 : 0, rent_per_month, status, req.params.id);
        res.json({ message: 'Room updated successfully' });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.delete('/api/rooms/:id', (req, res) => {
    try {
        const room = db.prepare('SELECT current_occupancy FROM rooms WHERE id = ?').get(req.params.id);
        if (!room) return res.status(404).json({ error: 'Room not found' });
        if (room.current_occupancy > 0) return res.status(400).json({ error: 'Cannot delete room with students' });

        const r = db.prepare('SELECT hostel_id FROM rooms WHERE id = ?').get(req.params.id);
        db.prepare('DELETE FROM rooms WHERE id = ?').run(req.params.id);
        db.prepare('UPDATE hostels SET total_rooms = total_rooms - 1 WHERE id = ?').run(r.hostel_id);
        res.json({ message: 'Room deleted successfully' });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// ============================================================
// HOSTELS
// ============================================================

app.get('/api/hostels', (req, res) => {
    try {
        res.json(db.prepare('SELECT * FROM hostels ORDER BY name').all());
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// ============================================================
// FEES — CRUD with TRANSACTION
// ============================================================

app.get('/api/fees', (req, res) => {
    try {
        const { student_id, status } = req.query;
        let query = `
      SELECT f.*, s.name as student_name, s.email as student_email
      FROM fees f
      JOIN students s ON f.student_id = s.id
      WHERE 1=1
    `;
        const params = [];
        if (student_id) { query += ' AND f.student_id = ?'; params.push(student_id); }
        if (status) { query += ' AND f.status = ?'; params.push(status); }
        query += ' ORDER BY f.created_at DESC';

        res.json(db.prepare(query).all(...params));
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.post('/api/fees', (req, res) => {
    try {
        const { student_id, amount, fee_type, due_date } = req.body;
        const result = db.prepare(`
      INSERT INTO fees (student_id, amount, fee_type, due_date) VALUES (?, ?, ?, ?)
    `).run(student_id, amount, fee_type, due_date);
        res.status(201).json({ id: result.lastInsertRowid, message: 'Fee record added' });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// TRANSACTION — Pay fee (update fee + set payment details atomically)
app.put('/api/fees/:id/pay', (req, res) => {
    try {
        const { payment_method, transaction_id } = req.body;
        const payFee = db.transaction(() => {
            const fee = db.prepare('SELECT * FROM fees WHERE id = ?').get(req.params.id);
            if (!fee) throw new Error('Fee not found');
            if (fee.status === 'Paid') throw new Error('Fee already paid');

            db.prepare(`
        UPDATE fees SET status='Paid', paid_date=DATE('now'), payment_method=?, transaction_id=?
        WHERE id=?
      `).run(payment_method, transaction_id || null, req.params.id);

            return { message: 'Payment recorded successfully' };
        });
        res.json(payFee());
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.delete('/api/fees/:id', (req, res) => {
    try {
        db.prepare('DELETE FROM fees WHERE id = ?').run(req.params.id);
        res.json({ message: 'Fee record deleted' });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// Fee summary using VIEW
app.get('/api/fees/summary/all', (req, res) => {
    try {
        res.json(db.prepare('SELECT * FROM fee_summary_view ORDER BY total_due DESC').all());
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// ============================================================
// COMPLAINTS — CRUD
// ============================================================

app.get('/api/complaints', (req, res) => {
    try {
        const { status, priority } = req.query;
        let query = `
      SELECT c.*, s.name as student_name, s.email as student_email,
        r.room_number, h.name as hostel_name
      FROM complaints c
      JOIN students s ON c.student_id = s.id
      LEFT JOIN rooms r ON s.room_id = r.id
      LEFT JOIN hostels h ON r.hostel_id = h.id
      WHERE 1=1
    `;
        const params = [];
        if (status) { query += ' AND c.status = ?'; params.push(status); }
        if (priority) { query += ' AND c.priority = ?'; params.push(priority); }
        query += ' ORDER BY c.filed_date DESC';

        res.json(db.prepare(query).all(...params));
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.post('/api/complaints', (req, res) => {
    try {
        const { student_id, category, priority, subject, description } = req.body;
        const result = db.prepare(`
      INSERT INTO complaints (student_id, category, priority, subject, description)
      VALUES (?, ?, ?, ?, ?)
    `).run(student_id, category, priority, subject, description);
        res.status(201).json({ id: result.lastInsertRowid, message: 'Complaint filed successfully' });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.put('/api/complaints/:id', (req, res) => {
    try {
        const { status, resolution } = req.body;
        const resolvedDate = (status === 'Resolved' || status === 'Closed') ? new Date().toISOString() : null;
        db.prepare(`
      UPDATE complaints SET status=?, resolution=?, resolved_date=? WHERE id=?
    `).run(status, resolution || null, resolvedDate, req.params.id);
        res.json({ message: 'Complaint updated successfully' });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.delete('/api/complaints/:id', (req, res) => {
    try {
        db.prepare('DELETE FROM complaints WHERE id = ?').run(req.params.id);
        res.json({ message: 'Complaint deleted' });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// ============================================================
// Fallback — serve index.html for SPA-like navigation
// ============================================================

app.get('*', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.listen(PORT, () => {
    console.log(`🏨 Hostel Management System running at http://localhost:${PORT}`);
});
