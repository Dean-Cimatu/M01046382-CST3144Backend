require("dotenv").config({ path: "./config.env" });

var express = require("express");
var cors = require("cors");
var path = require("path");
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
    const query = {
        $or: [
            { subject: { $regex: text, $options: "i" } },
            { location: { $regex: text, $options: "i" } },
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
