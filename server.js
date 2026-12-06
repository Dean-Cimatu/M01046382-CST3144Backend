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
