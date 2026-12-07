require("dotenv").config({ path: "./config.env" });

var express = require("express");
var cors = require("cors");
var path = require("path");
var crypto = require("crypto");
const { MongoClient, ObjectId } = require("mongodb");

// connect to atlas
const uri = process.env.MONGODB_PREFIX + process.env.MONGODB_USERNAME + ":" +
    process.env.MONGODB_PASSWORD + process.env.MONGODB_URL;
const client = new MongoClient(uri);
const db = client.db("afterschool");

var app = express();

app.use(cors());

app.use(express.json());

// logger
app.use(function(request, response, next) {
    console.log(new Date().toISOString() + " " + request.method + " " + request.url);
    next();
});

// lesson images
var imagePath = path.resolve(__dirname, "images");
app.use("/images", express.static(imagePath));

app.use("/images", function(request, response) {
    response.status(404).send("Image not found: " + request.url);
});

app.get("/lessons", async function(request, response) {
    let collection = db.collection("lessons");
    let results = await collection.find({}).toArray();
    response.json(results);
});

// search all lesson fields, e.g. /search?q=hen
app.get("/search", async function(request, response) {
    // escape characters like . or * so they are searched for as normal text
    const text = (request.query.q || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    // teachers whose first or last name matches, then include all of their lessons
    let teachers = await db.collection("teachers").find({
        $or: [
            { firstName: { $regex: text, $options: "i" } },
            { lastName: { $regex: text, $options: "i" } }
        ]
    }).toArray();
    let teacherLessons = teachers.flatMap(teacher => teacher.lessons);
    const query = {
        $or: [
            { id: { $in: teacherLessons } },
            { subject: { $regex: text, $options: "i" } },
            { location: { $regex: text, $options: "i" } },
            { day: { $regex: text, $options: "i" } },
            { time: { $regex: text, $options: "i" } },
            // price and availability are numbers so turn them into text first
            { $expr: { $regexMatch: { input: { $toString: "$price" }, regex: text } } },
            { $expr: { $regexMatch: { input: { $toString: "$availability" }, regex: text } } }
        ]
    };
    let collection = db.collection("lessons");
    let results = await collection.find(query).toArray();
    response.json(results);
});

// number of spaces already bought for one lesson, e.g. /enrolment/1001
app.get("/enrolment/:lessonid", async function(request, response) {
    const lessonID = Number(request.params.lessonid);
    if (isNaN(lessonID)) {
        return response.status(400).json({ error: "Invalid lesson id" });
    }
    let collection = db.collection("orders");
    let orders = await collection.find({ "lessons.lessonID": lessonID }).toArray();

    let enrolment = 0;
    for (const order of orders) {
        for (const item of order.lessons) {
            if (item.lessonID === lessonID) {
                enrolment += item.spaces;
            }
        }
    }
    response.json({ lessonID: lessonID, enrolment: enrolment });
});

app.get("/teachers", async function(request, response) {
    let collection = db.collection("teachers");
    let results = await collection.find({}).toArray();
    response.json(results);
});

// lessons taught by one teacher, e.g. /teachers/1/lessons
app.get("/teachers/:id/lessons", async function(request, response) {
    const teacherID = Number(request.params.id);
    if (isNaN(teacherID)) {
        return response.status(400).json({ error: "Invalid teacher id" });
    }
    let teacher = await db.collection("teachers").findOne({ id: teacherID });
    if (!teacher) {
        return response.status(404).json({ error: "Teacher not found" });
    }
    // $in finds every lesson whose id is in the teacher's lessons list
    let results = await db.collection("lessons").find({ id: { $in: teacher.lessons } }).toArray();
    response.json(results);
});

// passwords are never stored as plain text: scrypt + a random salt (built into node)
function hashPassword(password, salt) {
    return crypto.scryptSync(password, salt, 64).toString("hex");
}

// register a new user
app.post("/users", async function(request, response) {
    const { username, name, phone, email, password } = request.body || {};

    if (!/^[A-Za-z0-9_]{3,20}$/.test(username || "")) {
        return response.status(400).json({ error: "Username must be 3-20 letters, numbers or _" });
    }
    if (!/^[A-Za-z]+( [A-Za-z]+)*$/.test(name || "")) {
        return response.status(400).json({ error: "Name must be letters only" });
    }
    if (!/^[0-9]+$/.test(phone || "")) {
        return response.status(400).json({ error: "Phone must be numbers only" });
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email || "")) {
        return response.status(400).json({ error: "A valid email address is required" });
    }
    if (!/^(?=.*[A-Za-z])(?=.*[0-9]).{6,}$/.test(password || "")) {
        return response.status(400).json({ error: "Password needs 6+ characters with a letter and a number" });
    }

    let collection = db.collection("users");
    const existing = await collection.findOne({ username: username.toLowerCase() });
    if (existing) {
        return response.status(409).json({ error: "Username already taken" });
    }

    const salt = crypto.randomBytes(16).toString("hex");
    await collection.insertOne({
        username: username.toLowerCase(),
        name: name,
        phone: phone,
        email: email.toLowerCase(),
        salt: salt,
        passwordHash: hashPassword(password, salt)
    });
    response.status(201).json({ username: username.toLowerCase(), name: name, phone: phone, email: email.toLowerCase() });
});

// log in: check the password against the stored hash
app.post("/login", async function(request, response) {
    const { username, password } = request.body || {};
    if (!username || !password) {
        return response.status(400).json({ error: "Username and password are required" });
    }
    let user = await db.collection("users").findOne({ username: username.toLowerCase() });
    if (!user || hashPassword(password, user.salt) !== user.passwordHash) {
        return response.status(401).json({ error: "Wrong username or password" });
    }
    // a random token the front-end sends back to prove who it is on teacher/admin routes
    const token = crypto.randomBytes(24).toString("hex");
    await db.collection("users").updateOne({ _id: user._id }, { $set: { token: token } });
    response.json({
        username: user.username, name: user.name, phone: user.phone, email: user.email,
        role: user.role || "student", teacherID: user.teacherID || null, token: token
    });
});

// middleware for teacher/admin routes: finds the user from the token in the request header
async function requireStaff(request, response, next) {
    const token = request.get("x-token");
    const user = token ? await db.collection("users").findOne({ token: token }) : null;
    if (!user || (user.role !== "teacher" && user.role !== "admin")) {
        return response.status(403).json({ error: "Teachers and admins only" });
    }
    request.user = user;
    next();
}

// a teacher can only manage themselves, an admin can manage any teacher
function canManage(user, teacherID) {
    return user.role === "admin" || user.teacherID === teacherID;
}

// a teacher adds a new course: two weekly sessions, each saved as a lesson with 5 spaces
// e.g. body { subject, location, price, teacherID, sessions: [{ day: "Mon", time: "15:00" }, { day: "Thu", time: "15:00" }] }
app.post("/lessons", requireStaff, async function(request, response) {
    const { subject, location, price, teacherID, sessions } = request.body || {};
    if (!canManage(request.user, teacherID)) {
        return response.status(403).json({ error: "You can only add courses for yourself" });
    }
    if (!/^[A-Za-z0-9 ]{2,40}$/.test(subject || "")) {
        return response.status(400).json({ error: "Subject must be 2-40 letters or numbers" });
    }
    if (!/^[A-Za-z ]{2,40}$/.test(location || "")) {
        return response.status(400).json({ error: "Location must be letters only" });
    }
    if (!Number.isInteger(price) || price <= 0) {
        return response.status(400).json({ error: "Price must be a whole number above 0" });
    }
    if (!Array.isArray(sessions) || sessions.length !== 2 ||
        !sessions.every(s => /^(Mon|Tue|Wed|Thu|Fri|Sat)$/.test(s.day) && /^(1[0-7]):00$/.test(s.time))) {
        return response.status(400).json({ error: "Pick two sessions, Mon to Sat, starting 10:00 to 17:00" });
    }
    if (sessions[0].day === sessions[1].day && sessions[0].time === sessions[1].time) {
        return response.status(400).json({ error: "The two sessions must be at different times" });
    }

    let lessons = db.collection("lessons");
    let teacher = await db.collection("teachers").findOne({ id: teacherID });
    if (!teacher) {
        return response.status(404).json({ error: "Teacher not found" });
    }
    // a teacher cannot teach two sessions at the same time
    for (const session of sessions) {
        const clash = await lessons.findOne({ id: { $in: teacher.lessons }, day: session.day, time: session.time });
        if (clash) {
            return response.status(409).json({ error: "You already teach " + clash.subject + " on " + session.day + " at " + session.time });
        }
    }

    // next ids = highest existing id + 1, same for the course number
    const lastLesson = await lessons.find().sort({ id: -1 }).limit(1).toArray();
    const lastCourse = await lessons.find().sort({ course: -1 }).limit(1).toArray();
    const firstID = lastLesson.length > 0 ? lastLesson[0].id + 1 : 1001;
    const course = lastCourse.length > 0 ? lastCourse[0].course + 1 : 1;
    const newLessons = sessions.map((session, i) => ({
        id: firstID + i, course: course, subject: subject, location: location, price: price,
        day: session.day, time: session.time, availability: 5, image: "images/default.svg", alt: subject
    }));
    let result = await lessons.insertMany(newLessons);
    await db.collection("teachers").updateOne({ id: teacherID }, { $push: { lessons: { $each: [firstID, firstID + 1] } } });
    response.status(201).json(result);
});

// admin only: put every lesson back to 5 spaces and remove all orders, used to reset the demo
app.post("/reset", requireStaff, async function(request, response) {
    if (request.user.role !== "admin") {
        return response.status(403).json({ error: "Admins only" });
    }
    let lessons = await db.collection("lessons").updateMany({}, { $set: { availability: 5 } });
    let orders = await db.collection("orders").deleteMany({});
    console.log("Reset: " + lessons.modifiedCount + " lessons, " + orders.deletedCount + " orders removed");
    response.json({ lessonsReset: lessons.modifiedCount, ordersRemoved: orders.deletedCount });
});

// orders made with one phone number, used for the weekly timetable (guests and logged in users)
app.get("/orders/phone/:phone", async function(request, response) {
    const phone = request.params.phone;
    if (!/^[0-9]+$/.test(phone)) {
        return response.status(400).json({ error: "Phone must be numbers only" });
    }
    let collection = db.collection("orders");
    let results = await collection.find({ phone: phone }).toArray();
    response.json(results);
});

app.post("/orders", async function(request, response) {
    let collection = db.collection("orders");
    let result = await collection.insertOne(request.body);
    console.log("New order saved:", request.body);
    response.json(result);
});

app.get("/orders", async function(request, response) {
    let collection = db.collection("orders");
    let results = await collection.find({}).toArray();
    response.json(results);
});

// used by the postman tests to remove the test order
app.delete("/orders/:id", async function(request, response) {
    if (!ObjectId.isValid(request.params.id)) {
        return response.status(400).json({ error: "Invalid order id" });
    }
    let collection = db.collection("orders");
    const query = { _id: new ObjectId(request.params.id) };
    let result = await collection.deleteOne(query);
    console.log(result);
    response.json(result);
});

// updates whatever fields are sent in the body
app.put("/lessons/:_id", async function(request, response) {
    if (!ObjectId.isValid(request.params._id)) {
        return response.status(400).json({ error: "Invalid lesson id" });
    }
    let collection = db.collection("lessons");
    const query = { _id: new ObjectId(request.params._id) };
    const updates = { $set: request.body };
    let result = await collection.updateOne(query, updates);
    console.log(result);
    response.json(result);
});

app.use(function(request, response) {
    response.status(404).send("Page not found");
});

const port = process.env.PORT || 3000;

app.listen(port, function() {
    console.log("App started on port " + port);
});
