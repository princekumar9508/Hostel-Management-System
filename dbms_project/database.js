const Database = require('better-sqlite3');
const path = require('path');

const db = new Database(path.join(__dirname, 'hostel.db'));

// Enable WAL mode for better performance
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

// ============================================================
// DDL — CREATE TABLES (Normalized to 3NF)
// ============================================================

db.exec(`
  -- Hostel table (Parent entity)
  CREATE TABLE IF NOT EXISTS hostels (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    address TEXT NOT NULL,
    warden_name TEXT NOT NULL,
    warden_contact TEXT NOT NULL CHECK(length(warden_contact) = 10),
    total_rooms INTEGER NOT NULL DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  -- Room table (Child of Hostel — 2NF: depends on hostel_id)
  CREATE TABLE IF NOT EXISTS rooms (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    room_number TEXT NOT NULL,
    hostel_id INTEGER NOT NULL,
    room_type TEXT NOT NULL CHECK(room_type IN ('Single', 'Double', 'Triple', 'Dormitory')),
    capacity INTEGER NOT NULL CHECK(capacity > 0),
    current_occupancy INTEGER NOT NULL DEFAULT 0 CHECK(current_occupancy >= 0),
    floor INTEGER NOT NULL DEFAULT 1,
    has_ac INTEGER NOT NULL DEFAULT 0,
    has_wifi INTEGER NOT NULL DEFAULT 1,
    rent_per_month REAL NOT NULL CHECK(rent_per_month > 0),
    status TEXT NOT NULL DEFAULT 'Available' CHECK(status IN ('Available', 'Full', 'Maintenance')),
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(room_number, hostel_id),
    FOREIGN KEY (hostel_id) REFERENCES hostels(id) ON DELETE CASCADE
  );

  -- Student table (Child of Room — 3NF: no transitive dependency)
  CREATE TABLE IF NOT EXISTS students (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE,
    phone TEXT NOT NULL CHECK(length(phone) = 10),
    gender TEXT NOT NULL CHECK(gender IN ('Male', 'Female', 'Other')),
    age INTEGER NOT NULL CHECK(age >= 16 AND age <= 30),
    course TEXT NOT NULL,
    year INTEGER NOT NULL CHECK(year >= 1 AND year <= 5),
    room_id INTEGER,
    guardian_name TEXT NOT NULL,
    guardian_phone TEXT NOT NULL CHECK(length(guardian_phone) = 10),
    address TEXT NOT NULL,
    join_date DATE NOT NULL DEFAULT CURRENT_DATE,
    status TEXT NOT NULL DEFAULT 'Active' CHECK(status IN ('Active', 'Inactive', 'Graduated')),
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (room_id) REFERENCES rooms(id) ON DELETE SET NULL
  );

  -- Fee table (Child of Student — tracks payments)
  CREATE TABLE IF NOT EXISTS fees (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    student_id INTEGER NOT NULL,
    amount REAL NOT NULL CHECK(amount > 0),
    fee_type TEXT NOT NULL CHECK(fee_type IN ('Hostel Rent', 'Mess Fee', 'Maintenance', 'Security Deposit', 'Fine')),
    due_date DATE NOT NULL,
    paid_date DATE,
    payment_method TEXT CHECK(payment_method IN ('Cash', 'UPI', 'Card', 'Bank Transfer', NULL)),
    transaction_id TEXT,
    status TEXT NOT NULL DEFAULT 'Pending' CHECK(status IN ('Pending', 'Paid', 'Overdue')),
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (student_id) REFERENCES students(id) ON DELETE CASCADE
  );

  -- Complaint table (Child of Student)
  CREATE TABLE IF NOT EXISTS complaints (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    student_id INTEGER NOT NULL,
    category TEXT NOT NULL CHECK(category IN ('Maintenance', 'Cleanliness', 'Food', 'Security', 'Noise', 'Other')),
    priority TEXT NOT NULL DEFAULT 'Medium' CHECK(priority IN ('Low', 'Medium', 'High', 'Critical')),
    subject TEXT NOT NULL,
    description TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'Open' CHECK(status IN ('Open', 'In Progress', 'Resolved', 'Closed')),
    resolution TEXT,
    filed_date DATETIME DEFAULT CURRENT_TIMESTAMP,
    resolved_date DATETIME,
    FOREIGN KEY (student_id) REFERENCES students(id) ON DELETE CASCADE
  );
`);

// ============================================================
// INDEXES — Speed up frequent queries on foreign keys
// ============================================================

db.exec(`
  CREATE INDEX IF NOT EXISTS idx_rooms_hostel ON rooms(hostel_id);
  CREATE INDEX IF NOT EXISTS idx_students_room ON students(room_id);
  CREATE INDEX IF NOT EXISTS idx_fees_student ON fees(student_id);
  CREATE INDEX IF NOT EXISTS idx_fees_status ON fees(status);
  CREATE INDEX IF NOT EXISTS idx_complaints_student ON complaints(student_id);
  CREATE INDEX IF NOT EXISTS idx_complaints_status ON complaints(status);
`);

// ============================================================
// VIEWS — Pre-built queries for common operations
// ============================================================

db.exec(`
  -- View 1: Student details with room and hostel info (uses JOINs)
  CREATE VIEW IF NOT EXISTS student_details_view AS
  SELECT
    s.id, s.name, s.email, s.phone, s.gender, s.age,
    s.course, s.year, s.status AS student_status,
    s.guardian_name, s.guardian_phone, s.address, s.join_date,
    r.room_number, r.room_type, r.floor, r.rent_per_month,
    h.name AS hostel_name, h.warden_name
  FROM students s
  LEFT JOIN rooms r ON s.room_id = r.id
  LEFT JOIN hostels h ON r.hostel_id = h.id;

  -- View 2: Room occupancy summary (uses aggregation)
  CREATE VIEW IF NOT EXISTS room_occupancy_view AS
  SELECT
    r.id, r.room_number, r.room_type, r.capacity, r.current_occupancy,
    (r.capacity - r.current_occupancy) AS available_beds,
    r.rent_per_month, r.status, r.has_ac, r.has_wifi, r.floor,
    h.name AS hostel_name
  FROM rooms r
  JOIN hostels h ON r.hostel_id = h.id;

  -- View 3: Fee summary per student
  CREATE VIEW IF NOT EXISTS fee_summary_view AS
  SELECT
    s.id AS student_id, s.name AS student_name,
    COUNT(f.id) AS total_fees,
    SUM(CASE WHEN f.status = 'Paid' THEN f.amount ELSE 0 END) AS total_paid,
    SUM(CASE WHEN f.status IN ('Pending', 'Overdue') THEN f.amount ELSE 0 END) AS total_due,
    COUNT(CASE WHEN f.status = 'Overdue' THEN 1 END) AS overdue_count
  FROM students s
  LEFT JOIN fees f ON s.id = f.student_id
  GROUP BY s.id;
`);

// ============================================================
// TRIGGERS — Auto-update room occupancy
// ============================================================

db.exec(`
  -- Trigger: Increment occupancy when a student is assigned a room
  CREATE TRIGGER IF NOT EXISTS trg_student_room_assign
  AFTER UPDATE OF room_id ON students
  WHEN NEW.room_id IS NOT NULL AND (OLD.room_id IS NULL OR OLD.room_id != NEW.room_id)
  BEGIN
    UPDATE rooms SET current_occupancy = current_occupancy + 1 WHERE id = NEW.room_id;
    UPDATE rooms SET current_occupancy = current_occupancy - 1 WHERE id = OLD.room_id AND OLD.room_id IS NOT NULL;
    UPDATE rooms SET status = CASE WHEN current_occupancy >= capacity THEN 'Full' ELSE 'Available' END WHERE id = NEW.room_id;
    UPDATE rooms SET status = CASE WHEN current_occupancy >= capacity THEN 'Full' ELSE 'Available' END WHERE id = OLD.room_id AND OLD.room_id IS NOT NULL;
  END;

  -- Trigger: Decrement occupancy when student is removed from a room
  CREATE TRIGGER IF NOT EXISTS trg_student_room_remove
  AFTER DELETE ON students
  WHEN OLD.room_id IS NOT NULL
  BEGIN
    UPDATE rooms SET current_occupancy = current_occupancy - 1 WHERE id = OLD.room_id;
    UPDATE rooms SET status = 'Available' WHERE id = OLD.room_id AND current_occupancy < capacity;
  END;

  -- Trigger: Auto-set fee status to Overdue if past due date
  CREATE TRIGGER IF NOT EXISTS trg_fee_overdue_check
  AFTER INSERT ON fees
  WHEN NEW.status = 'Pending' AND NEW.due_date < DATE('now')
  BEGIN
    UPDATE fees SET status = 'Overdue' WHERE id = NEW.id;
  END;
`);

// ============================================================
// SEED DATA — Sample data for demonstration
// ============================================================

function seedDatabase() {
  const hostelCount = db.prepare('SELECT COUNT(*) as count FROM hostels').get().count;
  if (hostelCount > 0) return; // Already seeded

  const insertHostel = db.prepare(`INSERT INTO hostels (name, address, warden_name, warden_contact, total_rooms) VALUES (?, ?, ?, ?, ?)`);
  const insertRoom = db.prepare(`INSERT INTO rooms (room_number, hostel_id, room_type, capacity, current_occupancy, floor, has_ac, has_wifi, rent_per_month, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const insertStudent = db.prepare(`INSERT INTO students (name, email, phone, gender, age, course, year, room_id, guardian_name, guardian_phone, address, join_date, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const insertFee = db.prepare(`INSERT INTO fees (student_id, amount, fee_type, due_date, paid_date, payment_method, transaction_id, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
  const insertComplaint = db.prepare(`INSERT INTO complaints (student_id, category, priority, subject, description, status, filed_date) VALUES (?, ?, ?, ?, ?, ?, ?)`);

  const seed = db.transaction(() => {
    // Hostels
    insertHostel.run('Vivekananda Hostel', 'Block A, University Campus', 'Dr. Rajesh Kumar', '9876543210', 50);
    insertHostel.run('Tagore Hostel', 'Block B, University Campus', 'Prof. Anita Sharma', '9876543211', 40);
    insertHostel.run('Bose Hostel', 'Block C, University Campus', 'Dr. Suresh Patel', '9876543212', 30);

    // Rooms for Vivekananda Hostel (id=1)
    insertRoom.run('101', 1, 'Single', 1, 1, 1, 1, 1, 8000, 'Full');
    insertRoom.run('102', 1, 'Double', 2, 2, 1, 1, 1, 6000, 'Full');
    insertRoom.run('103', 1, 'Double', 2, 1, 1, 0, 1, 5000, 'Available');
    insertRoom.run('201', 1, 'Triple', 3, 2, 2, 0, 1, 4000, 'Available');
    insertRoom.run('202', 1, 'Single', 1, 0, 2, 1, 1, 8500, 'Available');
    insertRoom.run('301', 1, 'Dormitory', 6, 3, 3, 0, 1, 3000, 'Available');

    // Rooms for Tagore Hostel (id=2)
    insertRoom.run('101', 2, 'Double', 2, 1, 1, 1, 1, 6500, 'Available');
    insertRoom.run('102', 2, 'Single', 1, 1, 1, 1, 1, 9000, 'Full');
    insertRoom.run('201', 2, 'Triple', 3, 1, 2, 0, 1, 4500, 'Available');
    insertRoom.run('202', 2, 'Double', 2, 0, 2, 0, 1, 5500, 'Available');

    // Rooms for Bose Hostel (id=3)
    insertRoom.run('101', 3, 'Single', 1, 1, 1, 1, 1, 8000, 'Full');
    insertRoom.run('102', 3, 'Double', 2, 1, 1, 0, 1, 5000, 'Available');
    insertRoom.run('201', 3, 'Dormitory', 6, 2, 2, 0, 1, 3500, 'Available');

    // Students
    insertStudent.run('Aarav Sharma', 'aarav@email.com', '9000000001', 'Male', 20, 'B.Tech CSE', 2, 1, 'Ramesh Sharma', '9100000001', 'Delhi, India', '2025-07-15', 'Active');
    insertStudent.run('Priya Patel', 'priya@email.com', '9000000002', 'Female', 21, 'B.Tech ECE', 3, 2, 'Sunil Patel', '9100000002', 'Mumbai, India', '2024-07-10', 'Active');
    insertStudent.run('Rohit Singh', 'rohit@email.com', '9000000003', 'Male', 19, 'B.Tech IT', 1, 2, 'Vikram Singh', '9100000003', 'Lucknow, India', '2025-07-12', 'Active');
    insertStudent.run('Sneha Gupta', 'sneha@email.com', '9000000004', 'Female', 22, 'M.Tech CSE', 1, 3, 'Anil Gupta', '9100000004', 'Jaipur, India', '2025-08-01', 'Active');
    insertStudent.run('Vikash Kumar', 'vikash@email.com', '9000000005', 'Male', 20, 'B.Tech ME', 2, 4, 'Rajendra Kumar', '9100000005', 'Patna, India', '2025-07-20', 'Active');
    insertStudent.run('Ananya Reddy', 'ananya@email.com', '9000000006', 'Female', 21, 'B.Tech CSE', 3, 4, 'Krishna Reddy', '9100000006', 'Hyderabad, India', '2024-07-18', 'Active');
    insertStudent.run('Karan Mehta', 'karan@email.com', '9000000007', 'Male', 20, 'B.Tech EE', 2, 6, 'Suresh Mehta', '9100000007', 'Ahmedabad, India', '2025-07-25', 'Active');
    insertStudent.run('Nisha Verma', 'nisha@email.com', '9000000008', 'Female', 19, 'BCA', 1, 6, 'Dinesh Verma', '9100000008', 'Bhopal, India', '2025-08-05', 'Active');
    insertStudent.run('Arjun Das', 'arjun@email.com', '9000000009', 'Male', 22, 'M.Tech AI', 1, 6, 'Tapan Das', '9100000009', 'Kolkata, India', '2025-07-30', 'Active');
    insertStudent.run('Meera Iyer', 'meera@email.com', '9000000010', 'Female', 20, 'B.Tech CSE', 2, 7, 'Ganesh Iyer', '9100000010', 'Chennai, India', '2025-07-14', 'Active');
    insertStudent.run('Ravi Joshi', 'ravi@email.com', '9000000011', 'Male', 21, 'B.Tech CE', 3, 8, 'Mohan Joshi', '9100000011', 'Pune, India', '2024-07-22', 'Active');
    insertStudent.run('Pooja Nair', 'pooja@email.com', '9000000012', 'Female', 20, 'B.Tech BT', 2, 9, 'Rajan Nair', '9100000012', 'Kochi, India', '2025-07-28', 'Active');
    insertStudent.run('Amit Tiwari', 'amit@email.com', '9000000013', 'Male', 23, 'MBA', 2, 11, 'Shyam Tiwari', '9100000013', 'Varanasi, India', '2025-08-10', 'Active');
    insertStudent.run('Divya Saxena', 'divya@email.com', '9000000014', 'Female', 19, 'B.Tech CSE', 1, 12, 'Rakesh Saxena', '9100000014', 'Kanpur, India', '2025-07-16', 'Active');
    insertStudent.run('Siddharth Jain', 'siddharth@email.com', '9000000015', 'Male', 21, 'B.Tech CSE', 3, 13, 'Manoj Jain', '9100000015', 'Indore, India', '2024-07-20', 'Active');
    insertStudent.run('Kavya Pillai', 'kavya@email.com', '9000000016', 'Female', 20, 'B.Sc Physics', 2, 13, 'Ajay Pillai', '9100000016', 'Trivandrum, India', '2025-07-22', 'Active');

    // Fees
    insertFee.run(1, 8000, 'Hostel Rent', '2026-04-01', '2026-03-28', 'UPI', 'TXN001ABC', 'Paid');
    insertFee.run(1, 3500, 'Mess Fee', '2026-04-01', '2026-03-30', 'Card', 'TXN002DEF', 'Paid');
    insertFee.run(2, 6000, 'Hostel Rent', '2026-04-01', '2026-04-01', 'Bank Transfer', 'TXN003GHI', 'Paid');
    insertFee.run(3, 6000, 'Hostel Rent', '2026-04-01', null, null, null, 'Overdue');
    insertFee.run(4, 5000, 'Hostel Rent', '2026-04-01', '2026-04-02', 'UPI', 'TXN005MNO', 'Paid');
    insertFee.run(5, 4000, 'Hostel Rent', '2026-04-01', null, null, null, 'Overdue');
    insertFee.run(6, 4000, 'Hostel Rent', '2026-04-01', '2026-03-29', 'Cash', null, 'Paid');
    insertFee.run(7, 3000, 'Hostel Rent', '2026-04-01', null, null, null, 'Pending');
    insertFee.run(8, 3000, 'Hostel Rent', '2026-04-01', null, null, null, 'Pending');
    insertFee.run(9, 3000, 'Hostel Rent', '2026-04-01', '2026-04-01', 'UPI', 'TXN010VWX', 'Paid');
    insertFee.run(10, 6500, 'Hostel Rent', '2026-04-01', null, null, null, 'Overdue');
    insertFee.run(1, 10000, 'Security Deposit', '2025-07-15', '2025-07-15', 'Bank Transfer', 'TXN011YZA', 'Paid');
    insertFee.run(2, 10000, 'Security Deposit', '2024-07-10', '2024-07-10', 'Bank Transfer', 'TXN012BCD', 'Paid');
    insertFee.run(5, 2000, 'Fine', '2026-03-15', null, null, null, 'Overdue');
    insertFee.run(11, 9000, 'Hostel Rent', '2026-04-01', '2026-04-03', 'Card', 'TXN-R11', 'Paid');
    insertFee.run(12, 4500, 'Hostel Rent', '2026-04-01', null, null, null, 'Pending');

    // Complaints
    insertComplaint.run(3, 'Maintenance', 'High', 'Broken Window', 'The window in room 102 is broken and needs immediate repair.', 'Open', '2026-04-15');
    insertComplaint.run(5, 'Food', 'Medium', 'Food Quality', 'The mess food quality has significantly decreased this week.', 'In Progress', '2026-04-12');
    insertComplaint.run(1, 'Cleanliness', 'Low', 'Bathroom Cleaning', 'Bathroom cleaning is not done regularly on the first floor.', 'Resolved', '2026-04-08');
    insertComplaint.run(8, 'Security', 'Critical', 'Gate Security', 'The main gate security guard is absent during night shifts.', 'Open', '2026-04-18');
    insertComplaint.run(10, 'Noise', 'Medium', 'Late Night Noise', 'Excessive noise from room 103 area after midnight.', 'Open', '2026-04-20');
    insertComplaint.run(6, 'Maintenance', 'High', 'Water Leakage', 'There is water leaking from the ceiling in room 201.', 'In Progress', '2026-04-16');
    insertComplaint.run(14, 'Other', 'Low', 'Wi-Fi Speed', 'Wi-Fi speed is very slow in the evening hours.', 'Open', '2026-04-19');
  });

  seed();
  console.log('✅ Database seeded with sample data.');
}

seedDatabase();

module.exports = db;
