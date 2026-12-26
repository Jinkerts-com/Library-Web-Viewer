import { describe, expect, test } from "bun:test";
import {
    LIBRARY_COOKIE_NAME,
    librarySelectionCookie,
    parseLibrariesEnv,
    resolveLibraryId,
    type LibraryEntry,
} from "../src/lib/librariesConfig";

describe("parseLibrariesEnv", () => {
    test("returns [] when neither LIBRARIES nor LIBRARY_PATH is configured", () => {
        expect(parseLibrariesEnv({})).toEqual([]);
        expect(parseLibrariesEnv({ LIBRARIES: "", LIBRARY_PATH: "" })).toEqual([]);
        expect(parseLibrariesEnv({ LIBRARIES: "   ", LIBRARY_PATH: "   " })).toEqual([]);
    });

    test("parses semicolon-separated Name=Path entries", () => {
        const entries = parseLibrariesEnv({
            LIBRARIES: "Main=/data/Main Library.library; Photos=/data/Photos.library",
        });
        expect(entries).toEqual([
            { id: "main", name: "Main", path: "/data/Main Library.library" },
            { id: "photos", name: "Photos", path: "/data/Photos.library" },
        ]);
    });

    test("parses newline-separated Name=Path entries and trims whitespace", () => {
        const entries = parseLibrariesEnv({
            LIBRARIES: "  Alpha = /libs/alpha.library  \n\n Beta = /libs/beta.library  ",
        });
        expect(entries).toEqual([
            { id: "alpha", name: "Alpha", path: "/libs/alpha.library" },
            { id: "beta", name: "Beta", path: "/libs/beta.library" },
        ]);
    });

    test("parses bare paths, deriving name from basename without .library", () => {
        const entries = parseLibrariesEnv({
            LIBRARIES: "/data/My Assets.library;/data/Other",
        });
        expect(entries).toEqual([
            { id: "my-assets", name: "My Assets", path: "/data/My Assets.library" },
            { id: "other", name: "Other", path: "/data/Other" },
        ]);
    });

    test("supports Windows paths and case-insensitive .library suffix", () => {
        const entries = parseLibrariesEnv({
            LIBRARIES: "Win=C:\\Assets\\Win.LIBRARY",
        });
        expect(entries).toEqual([
            { id: "win", name: "Win", path: "C:\\Assets\\Win.LIBRARY" },
        ]);
        expect(parseLibrariesEnv({ LIBRARY_PATH: "C:\\Assets\\Some Lib.Library" })).toEqual([
            { id: "default", name: "Some Lib", path: "C:\\Assets\\Some Lib.Library" },
        ]);
    });

    test("parses JSON array entries with explicit and derived ids", () => {
        const entries = parseLibrariesEnv({
            LIBRARIES: JSON.stringify([
                { id: "Main_Lib", name: "Main Library", path: "/libs/main" },
                { name: "Photos & More", path: "/libs/photos" },
                { id: "custom", path: "/libs/unnamed.library" },
            ]),
        });
        expect(entries).toEqual([
            { id: "main-lib", name: "Main Library", path: "/libs/main" },
            { id: "photos-more", name: "Photos & More", path: "/libs/photos" },
            { id: "custom", name: "unnamed", path: "/libs/unnamed.library" },
        ]);
    });

    test("JSON handles leading whitespace and skips invalid entries", () => {
        const entries = parseLibrariesEnv({
            LIBRARIES: `  ${JSON.stringify([
                { name: "Good", path: "/good" },
                { name: "Missing path" },
                { name: "Empty path", path: "  " },
                null,
                "not-an-object",
                { name: "Blank name", path: "/fallback.library" },
            ])}  `,
        });
        expect(entries).toEqual([
            { id: "good", name: "Good", path: "/good" },
            { id: "blank-name", name: "Blank name", path: "/fallback.library" },
        ]);
    });

    test("invalid JSON returns [] rather than throwing", () => {
        expect(parseLibrariesEnv({ LIBRARIES: "[not json" })).toEqual([]);
        expect(parseLibrariesEnv({ LIBRARIES: "[]" })).toEqual([]);
    });

    test("falls back to LIBRARY_PATH when LIBRARIES is unset, empty, or whitespace", () => {
        const expected = [{ id: "default", name: "My Library", path: "/data/My Library.library" }];
        expect(parseLibrariesEnv({ LIBRARY_PATH: "  /data/My Library.library  " })).toEqual(expected);
        expect(parseLibrariesEnv({ LIBRARIES: "", LIBRARY_PATH: "/data/My Library.library" })).toEqual(expected);
        expect(parseLibrariesEnv({ LIBRARIES: "  ", LIBRARY_PATH: "/data/My Library.library" })).toEqual(expected);
    });

    test("LIBRARY_PATH name fallback is 'Library' when basename has no usable name", () => {
        expect(parseLibrariesEnv({ LIBRARY_PATH: "/data/.library" })).toEqual([
            { id: "default", name: "Library", path: "/data/.library" },
        ]);
    });

    test("LIBRARIES takes precedence over LIBRARY_PATH", () => {
        const entries = parseLibrariesEnv({
            LIBRARIES: "One=/one;Two=/two",
            LIBRARY_PATH: "/legacy",
        });
        expect(entries.map((entry) => entry.id)).toEqual(["one", "two"]);
    });

    test("deduplicates slugs from delimited names and JSON ids", () => {
        const delimited = parseLibrariesEnv({
            LIBRARIES: "My Lib=/a;my_lib=/b;MY LIB=/c",
        });
        expect(delimited.map((entry) => entry.id)).toEqual(["my-lib", "my-lib-2", "my-lib-3"]);

        const json = parseLibrariesEnv({
            LIBRARIES: JSON.stringify([
                { id: "Foo Bar!", name: "First", path: "/a" },
                { id: "foo-bar", name: "Second", path: "/b" },
                { name: "Foo  Bar", path: "/c" },
                { id: "foo-bar-2", name: "Explicit", path: "/d" },
                { id: "FOO_BAR", name: "Fourth collision", path: "/e" },
            ]),
        });
        expect(json.map((entry) => entry.id)).toEqual([
            "foo-bar",
            "foo-bar-2",
            "foo-bar-3",
            "foo-bar-2-2",
            "foo-bar-4",
        ]);
    });

    test("falls back to a non-empty slug when the name has no alphanumerics", () => {
        const entries = parseLibrariesEnv({
            LIBRARIES: "!!! = /!!!; ??? = /???",
        });
        expect(entries.map((entry) => entry.id)).toEqual(["library", "library-2"]);
    });
});

describe("resolveLibraryId", () => {
    const libraries: LibraryEntry[] = [
        { id: "main", name: "Main", path: "/main" },
        { id: "photos", name: "Photos", path: "/photos" },
        { id: "archive", name: "Archive", path: "/archive" },
    ];

    function request(url: string, cookie?: string): Request {
        return new Request(url, cookie ? { headers: { cookie } } : undefined);
    }

    test("returns null when there are no libraries", () => {
        expect(resolveLibraryId(request("http://localhost/?lib=main"), [])).toBeNull();
        expect(resolveLibraryId(request("http://localhost/"), [])).toBeNull();
    });

    test("defaults to the first library when no selection is supplied", () => {
        expect(resolveLibraryId(request("http://localhost/"), libraries)).toBe("main");
    });

    test("query ?lib= selects a library and takes precedence over the cookie", () => {
        const req = request(
            "http://localhost/?lib=photos",
            `${LIBRARY_COOKIE_NAME}=archive`,
        );
        expect(resolveLibraryId(req, libraries)).toBe("photos");
    });

    test("cookie selects a library when no query param is present", () => {
        const req = request(
            "http://localhost/gallery",
            `theme=dark; ${LIBRARY_COOKIE_NAME}=archive; other=1`,
        );
        expect(resolveLibraryId(req, libraries)).toBe("archive");
    });

    test("decodes URI-encoded cookie values and tolerates malformed encoding", () => {
        expect(
            resolveLibraryId(request("http://localhost/", `${LIBRARY_COOKIE_NAME}=photos`), libraries),
        ).toBe("photos");
        expect(
            resolveLibraryId(request("http://localhost/", `${LIBRARY_COOKIE_NAME}=%E0%A4%A`), libraries),
        ).toBe("main");
    });

    test("unknown or invalid query/cookie IDs fall back to the first library", () => {
        expect(resolveLibraryId(request("http://localhost/?lib=missing"), libraries)).toBe("main");
        expect(resolveLibraryId(request("http://localhost/?lib="), libraries)).toBe("main");
        expect(
            resolveLibraryId(request("http://localhost/", `${LIBRARY_COOKIE_NAME}=missing`), libraries),
        ).toBe("main");
    });

    test("an unknown query param falls through to a valid cookie selection", () => {
        const req = request(
            "http://localhost/?lib=missing",
            `${LIBRARY_COOKIE_NAME}=photos`,
        );
        expect(resolveLibraryId(req, libraries)).toBe("photos");
    });
});

describe("librarySelectionCookie", () => {
    test("builds a path-scoped SameSite=Lax cookie without Secure by default", () => {
        expect(librarySelectionCookie("photos")).toBe(
            "lwv_library=photos; Path=/; SameSite=Lax",
        );
        expect(librarySelectionCookie("photos", false)).toBe(
            "lwv_library=photos; Path=/; SameSite=Lax",
        );
    });

    test("appends Secure when requested and URI-encodes the id", () => {
        expect(librarySelectionCookie("my lib/1", true)).toBe(
            "lwv_library=my%20lib%2F1; Path=/; SameSite=Lax; Secure",
        );
    });

    test("cookie name constant matches the cookie written", () => {
        expect(LIBRARY_COOKIE_NAME).toBe("lwv_library");
        expect(librarySelectionCookie("main").startsWith(`${LIBRARY_COOKIE_NAME}=main;`)).toBe(true);
    });
});
