// Шляхи, що працюють і в робочій теці розробки, і в розпакованому архіві
const fs = require("fs"), path = require("path");
const first = (...c) => c.find(p => fs.existsSync(p));
module.exports = {
  app: first(path.join(__dirname, "../../server/app.js"), path.join(__dirname, "../../app.js")),
  dagre: first(path.join(__dirname, "../../server/public/vendor/dagre.min.js"), path.join(__dirname, "../../public/vendor/dagre.min.js")),
  artifact: first(path.join(__dirname, "../../dist/artifact.html"), path.join(__dirname, "../../client/dist/artifact.html")),
  fixtures: path.join(__dirname, "../fixtures")
};
