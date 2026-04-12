/** @type {import('jest').Config} */
module.exports = {
    preset: "ts-jest",
    testEnvironment: "node",
    testMatch: [
        "**/tests/**/*.test.ts",
    ],
    moduleFileExtensions: ["ts", "js", "json"],
    // adapte ce chemin selon où est ton code
    moduleNameMapper: {
        "^src/(.*)$": "<rootDir>/src/$1",
    },
};