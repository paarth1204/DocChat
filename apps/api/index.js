// Vercel entry point. `npm run build` compiles the API with tsc into dist/, and Vercel serves
// the Express app exported here. Pointing Vercel at compiled JavaScript skips its own
// TypeScript step, which resolves some packages (helmet, openai) to their CommonJS types
// and fails on their default exports. The express import is what Vercel's Express
// detection looks for in an entry file.
import "express";

export { default } from "./dist/app.js";
