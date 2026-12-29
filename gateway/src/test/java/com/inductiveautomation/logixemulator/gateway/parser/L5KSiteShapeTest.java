package com.inductiveautomation.logixemulator.gateway.parser;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Named;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.MethodSource;

import java.io.IOException;
import java.io.Reader;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Properties;
import java.util.Set;
import java.util.concurrent.Callable;
import java.util.stream.Stream;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * Instance counts and structural invariants for a whole-site export (L5K-GRAMMAR.md §6.1 / §3.8).
 *
 * <p>Every run uses {@link SiteShapedL5K}, invented files with the same instance counts and block nesting as the
 * site exports, about the same number of lines and half the bytes. Because their text is known, the members,
 * access, dimensions and alias targets that come out of the parser are checked against it too.
 *
 * <p>When {@code PLC_EMU_PRIVATE_L5K_DIR} names a folder holding the private site exports, the counts and
 * invariants also run against those, as an extra that nothing gates on. No name from them is written here: the
 * folder's {@code private-run.properties} supplies the two file names ({@code fileA}, {@code fileC}) and the three
 * program names file C's counts are checked by ({@code fbdAndBlocks}, {@code blocks}, {@code mixed}).
 *
 * <p>The acceptance oracle is the INSTANCE-level counts plus structural invariants; the
 * expanded-node totals are deliberately NOT asserted (policy-sensitive - §3.8's LOW-confidence
 * note).
 */
@Tag("l5k")
class L5KSiteShapeTest {

    /** In the private folder: the names that stay out of the repo. */
    private static final String PRIVATE_SETTINGS = "private-run.properties";

    /** §5.1/§6.1(4) rung-token blacklist. MESSAGE is deliberately absent - it is a legitimate
     *  predefined type (see L5KParser.LADDER_MNEMONICS Javadoc). */
    private static final Set<String> RUNG_NAMES =
        Set.of("N", "I", "D", "IR", "rR", "R", "rI", "rN", "e", "er", "RC");
    private static final Set<String> MNEMONIC_TYPES = Set.of(
        "XIC", "XIO", "OTE", "OTL", "OTU", "COP", "CPS", "EQ", "EQU", "NEQ", "LBL", "MOV",
        "TON", "TOF", "RTO", "JSR", "MSG", "MUL", "DIV", "ADD", "SUB", "CLR", "NOP", "ONS");

    /** File C's programs with 17, 5 and 7 tags. */
    private record ProgramNames(String fbdAndBlocks, String blocks, String mixed) { }

    /** One file to parse, read only when its own case runs, so a missing private file fails that case alone. */
    private record Export(Callable<String> content, Callable<ProgramNames> programs) { }

    private L5KParser parser;

    @BeforeEach
    void setUp() {
        parser = new L5KParser();
    }

    static Stream<Named<Export>> siteA() {
        return exports(SiteShapedL5K::fileA, "fileA");
    }

    static Stream<Named<Export>> siteC() {
        return exports(SiteShapedL5K::fileC, "fileC");
    }

    private static Stream<Named<Export>> exports(Callable<String> generated, String fileKey) {
        Named<Export> invented = Named.of("generated site-shaped file", new Export(generated,
            () -> new ProgramNames(SiteShapedL5K.FBD_AND_BLOCKS, SiteShapedL5K.BLOCKS, SiteShapedL5K.MIXED)));
        String setting = System.getenv("PLC_EMU_PRIVATE_L5K_DIR");
        if (setting == null || setting.isBlank()) {
            return Stream.of(invented);
        }
        Path dir = Path.of(setting.replaceFirst("^~", System.getProperty("user.home")));
        return Stream.of(invented, Named.of("private " + fileKey, new Export(
            () -> Files.readString(present(dir.resolve(privateSetting(dir, fileKey)))),
            () -> new ProgramNames(privateSetting(dir, "fbdAndBlocks"), privateSetting(dir, "blocks"),
                privateSetting(dir, "mixed")))));
    }

    private static Path present(Path file) {
        assertThat(file).as("private file present: %s", file).exists();
        return file;
    }

    private static String privateSetting(Path dir, String key) throws IOException {
        Path file = present(dir.resolve(PRIVATE_SETTINGS));
        Properties settings = new Properties();
        try (Reader reader = Files.newBufferedReader(file)) {
            settings.load(reader);
        }
        String value = settings.getProperty(key);
        assertThat(value).as("key '%s' in %s", key, file).isNotBlank();
        return value.strip();
    }

    // ---------------------------------------------------------------------------------------
    // File A (§6.1 File A rows 1-8)
    // ---------------------------------------------------------------------------------------

    @ParameterizedTest(name = "{0}")
    @MethodSource("siteA")
    @DisplayName("File A: 1224 controller tags (572 aliases, 12 arrays -> 102 elements), 3 empty "
        + "programs, 27 UDTs, 137 AOIs, zero rung-token tags, structurally clean")
    void fileAGroundTruth(Export export) throws Exception {
        JsonObject result = parser.parseContent(export.content().call(), "siteA.L5K");
        assertThat(result).as("file A parses (no hard fail)").isNotNull();

        JsonObject summary = result.getAsJsonObject("parseSummary");

        // A.1 - instance counts
        assertThat(summary.get("controllerTagCount").getAsInt()).isEqualTo(1224);
        assertThat(summary.get("aliasTagCount").getAsInt()).isEqualTo(572);
        assertThat(summary.get("arrayTagCount").getAsInt()).isEqualTo(12);

        // A.2 - 3 programs, each with 0 tags
        JsonArray programs = result.getAsJsonArray("programs");
        assertThat(programs).hasSize(3);
        for (JsonElement p : programs) {
            assertThat(p.getAsJsonObject().getAsJsonArray("tags"))
                .as("program %s has no tags", p.getAsJsonObject().get("name").getAsString())
                .isEmpty();
        }

        // A.3 - type definition counts
        assertThat(summary.get("udtDefCount").getAsInt()).isEqualTo(27);
        assertThat(summary.get("aoiDefCount").getAsInt()).isEqualTo(137);

        // A.4 - zero rung-token tags anywhere in the model
        assertNoRungArtefacts(result);

        // A.5 - loud accounting is clean
        assertThat(summary.get("structurallyClean").getAsBoolean()).isTrue();
        assertThat(summary.get("skippedTagLines").getAsInt()).isZero();

        // A.6 - at least one alias tag exists, carrying its target; NodeId is the bare alias
        // name (the parsed model's "name" field IS the bare identifier the policy emits).
        JsonArray globalTags = result.getAsJsonArray("global_tags");
        JsonObject firstAlias = null;
        for (JsonElement t : globalTags) {
            if (t.getAsJsonObject().has("alias_for")) {
                firstAlias = t.getAsJsonObject();
                break;
            }
        }
        assertThat(firstAlias).isNotNull();
        assertThat(firstAlias.get("name").getAsString()).isNotEmpty();
        assertThat(firstAlias.get("name").getAsString()).doesNotContain(".", "[", ":");
        assertThat(firstAlias.get("alias_for").getAsString()).isNotEmpty();

        // A.7 - array shape: exactly one DINT[2], ten STRING[5] + one STRING[50]; 102 elements
        // in total (2 + 10*5 + 50).
        Map<String, List<String>> arrayDimsByType = new LinkedHashMap<>();
        int totalElements = 0;
        for (JsonElement t : globalTags) {
            JsonObject tag = t.getAsJsonObject();
            if (tag.has("isArray") && tag.get("isArray").getAsBoolean()) {
                String type = tag.get("data_type").getAsString();
                String dims = tag.get("dimensions").getAsString();
                arrayDimsByType.computeIfAbsent(type, k -> new ArrayList<>()).add(dims);
                int product = 1;
                for (String d : dims.split(",")) {
                    product *= Integer.parseInt(d.trim());
                }
                totalElements += product;
            }
        }
        assertThat(arrayDimsByType.get("DINT")).containsExactly("2");
        assertThat(arrayDimsByType.get("STRING"))
            .hasSize(11)
            .contains("50");
        assertThat(arrayDimsByType.get("STRING").stream().filter("5"::equals).count()).isEqualTo(10);
        assertThat(totalElements).isEqualTo(102);

        // STRING array elements each expose .LEN + .DATA[i] through the model's udt_members.
        for (JsonElement t : globalTags) {
            JsonObject tag = t.getAsJsonObject();
            if (tag.has("isArray") && "STRING".equals(tag.get("data_type").getAsString())) {
                assertThat(memberNames(tag)).containsExactly("LEN", "DATA");
            }
        }

        // A.8 - absence: no AOI-local ExternalAccess=None member on any instance, and no
        // DINT[30] one leaked to controller scope. The None population is large and counted.
        assertNoHiddenMembers(result);
        for (JsonElement t : globalTags) {
            JsonObject tag = t.getAsJsonObject();
            boolean dint30 = "DINT".equals(tag.get("data_type").getAsString())
                && tag.has("dimensions") && "30".equals(tag.get("dimensions").getAsString());
            assertThat(dint30)
                .as("an AOI-local DINT[30] must not surface as a controller tag")
                .isFalse();
        }
        assertThat(summary.get("droppedNoneAccess").getAsInt())
            .as("file A's AOI locals are overwhelmingly ExternalAccess=None (§3.3: 2632)")
            .isGreaterThan(2000);
    }

    // ---------------------------------------------------------------------------------------
    // File C (§6.1 File C rows 1-7)
    // ---------------------------------------------------------------------------------------

    @ParameterizedTest(name = "{0}")
    @MethodSource("siteC")
    @DisplayName("File C: 545 controller tags (0 aliases, 2 arrays-of-UDT 45+40), program tags "
        + "17 / 5 / 7 in three of 7 programs, 11 UDTs, 13 AOIs, zero rung-token tags, clean")
    void fileCGroundTruth(Export export) throws Exception {
        JsonObject result = parser.parseContent(export.content().call(), "siteC.L5K");
        assertThat(result).as("file C parses (no hard fail)").isNotNull();
        ProgramNames names = export.programs().call();

        JsonObject summary = result.getAsJsonObject("parseSummary");

        // C.1
        assertThat(summary.get("controllerTagCount").getAsInt()).isEqualTo(545);
        assertThat(summary.get("aliasTagCount").getAsInt()).isZero();
        assertThat(summary.get("arrayTagCount").getAsInt()).isEqualTo(2);

        // C.2 - program tag counts
        JsonObject programCounts = summary.getAsJsonObject("programTagCounts");
        assertThat(programCounts.get(names.fbdAndBlocks()).getAsInt()).isEqualTo(17);
        assertThat(programCounts.get(names.blocks()).getAsInt()).isEqualTo(5);
        assertThat(programCounts.get(names.mixed()).getAsInt()).isEqualTo(7);
        int totalProgramTags = 0;
        for (String key : programCounts.keySet()) {
            totalProgramTags += programCounts.get(key).getAsInt();
        }
        assertThat(totalProgramTags).isEqualTo(29);
        assertThat(programCounts.keySet()).hasSize(7);

        // C.3
        assertThat(summary.get("udtDefCount").getAsInt()).isEqualTo(11);
        assertThat(summary.get("aoiDefCount").getAsInt()).isEqualTo(13);

        // C.4
        assertNoRungArtefacts(result);
        assertThat(summary.get("structurallyClean").getAsBoolean()).isTrue();
        assertThat(summary.get("skippedTagLines").getAsInt()).isZero();

        // C.5 - the 17-tag program: FBD_TIMER instances expand to their member set; FBD_COMPARE/
        // FBD_ONESHOT are either expanded or counted in unmodelledFbdTypes - never silently dropped.
        JsonArray fbdTags = findByName(result.getAsJsonArray("programs"), names.fbdAndBlocks()).getAsJsonArray("tags");
        int fbdTimerCount = 0;
        int otherFbdCount = 0;
        int unexpandedOtherFbd = 0;
        for (JsonElement t : fbdTags) {
            JsonObject tag = t.getAsJsonObject();
            String type = tag.get("data_type").getAsString();
            if ("FBD_TIMER".equals(type)) {
                fbdTimerCount++;
                assertThat(memberNames(tag)).contains("PRE", "ACC", "DN");
            } else if (type.startsWith("FBD_")) {
                otherFbdCount++;
                if (!tag.has("udt_members")) {
                    unexpandedOtherFbd++;
                }
            }
        }
        assertThat(fbdTimerCount).isGreaterThan(0);
        assertThat(otherFbdCount).isGreaterThan(0);
        if (unexpandedOtherFbd > 0) {
            assertThat(summary.get("unmodelledFbdTypes").getAsInt())
                .as("unexpanded FBD instances must be counted, never silently dropped")
                .isGreaterThanOrEqualTo(unexpandedOtherFbd);
        }

        // C.6 - the two controller arrays-of-UDT keep their 45/40 dimensions and expand members.
        List<JsonObject> arrayTags = new ArrayList<>();
        for (JsonElement t : result.getAsJsonArray("global_tags")) {
            JsonObject tag = t.getAsJsonObject();
            if (tag.has("isArray") && tag.get("isArray").getAsBoolean()) {
                arrayTags.add(tag);
            }
        }
        assertThat(arrayTags).hasSize(2);
        List<String> dims = arrayTags.stream().map(t -> t.get("dimensions").getAsString()).toList();
        assertThat(dims).containsExactlyInAnyOrder("45", "40");
        for (JsonObject arrayTag : arrayTags) {
            assertThat(arrayTag.has("udt_members"))
                .as("array-of-UDT %s expands element structures (ADDRESSING.md §3.6)",
                    arrayTag.get("name").getAsString())
                .isTrue();
        }

        // C.7 - AOI visibility honoured per member: None locals are on no instance (counted, 255 in
        // file C) and at least one instance shows more than the two enable pins.
        assertThat(summary.get("droppedNoneAccess").getAsInt()).isGreaterThan(0);
        assertNoHiddenMembers(result);
        Set<String> aoiNames = new java.util.HashSet<>();
        for (JsonElement a : result.getAsJsonArray("aois")) {
            aoiNames.add(a.getAsJsonObject().get("name").getAsString());
        }
        boolean someAoiInstanceHasMembers = false;
        for (JsonElement t : result.getAsJsonArray("global_tags")) {
            JsonObject tag = t.getAsJsonObject();
            if (aoiNames.contains(tag.get("data_type").getAsString())
                && memberNames(tag).size() > 2) { // more than just EnableIn/EnableOut
                someAoiInstanceHasMembers = true;
                break;
            }
        }
        assertThat(someAoiInstanceHasMembers)
            .as("at least one AOI instance exposes visible params/locals beyond the enable pins")
            .isTrue();
    }

    // ---------------------------------------------------------------------------------------
    // Against the generated text: what SiteShapedL5K declares is what every instance carries
    // ---------------------------------------------------------------------------------------

    @Test
    @DisplayName("generated file A: every UDT and AOI instance has exactly the declared members, access and dimensions")
    void generatedFileAMembers() {
        JsonObject result = parser.parseContent(SiteShapedL5K.fileA(), "siteA.L5K");

        Map<String, List<String>> types = new LinkedHashMap<>();
        for (int u = 0; u < 27; u++) {
            types.put("Udt_" + u, udtMembers(u));
        }
        for (int a = 0; a < 137; a++) {
            types.put("Aoi_" + a, aoiMembers(2, 2));
        }
        assertDeclaredMembers(result, types, 251 + 30);
    }

    @Test
    @DisplayName("generated file C: every UDT, array-of-UDT and AOI instance has exactly the declared members")
    void generatedFileCMembers() {
        JsonObject result = parser.parseContent(SiteShapedL5K.fileC(), "siteC.L5K");

        Map<String, List<String>> types = new LinkedHashMap<>();
        for (int u = 0; u < 11; u++) {
            types.put("Udt_" + u, udtMembers(u));
        }
        for (int a = 0; a < 13; a++) {
            types.put("Aoi_" + a, aoiMembers(SiteShapedL5K.share(220, a), SiteShapedL5K.share(79, a)));
        }
        // controller: 96 AOI and 5 UDT instances; programs: 4 + 5 + 1 AOI instances
        assertDeclaredMembers(result, types, 96 + 5 + 10);
    }

    @Test
    @DisplayName("generated file A: every alias keeps its declared target and takes its type from it")
    void generatedFileAAliases() {
        JsonObject result = parser.parseContent(SiteShapedL5K.fileA(), "siteA.L5K");

        List<String> expected = new ArrayList<>();
        for (int i = 0; i < 572; i++) {
            expected.add("Link_" + i + switch (i % 3) {
                case 0 -> " OF Value_" + (i % 241) + "." + (i % 8) + " : BOOL";
                case 1 -> " OF Rack:1:I.Ch" + (i % 16) + "Data : REAL";
                default -> " OF Value_" + (i % 241) + " : DINT";
            });
        }
        List<String> parsed = new ArrayList<>();
        for (JsonElement t : result.getAsJsonArray("global_tags")) {
            JsonObject tag = t.getAsJsonObject();
            if (tag.has("alias_for")) {
                parsed.add(tag.get("name").getAsString() + " OF " + tag.get("alias_for").getAsString()
                    + " : " + tag.get("data_type").getAsString());
            }
        }
        assertThat(parsed).containsExactlyElementsOf(expected);
    }

    /** The members {@code DATATYPE Udt_u} declares: the hidden bit host is not one, its two BITs are. */
    private static List<String> udtMembers(int u) {
        List<String> members = new ArrayList<>(List.of("Count:DINT", "Level:REAL", "Delay:TIMER{*}",
            "History:DINT[10]", "Running:BOOL", "Fault:BOOL"));
        if (u % 2 == 1) {
            members.add("Child:Udt_" + (u - 1) + "{" + String.join(", ", udtMembers(u - 1)) + "}");
        }
        return members;
    }

    /** What an instance of a generated AOI shows: no InOut parameter and no None local. */
    private static List<String> aoiMembers(int readWrite, int readOnly) {
        List<String> members = new ArrayList<>(List.of("EnableIn:BOOL ro", "EnableOut:BOOL ro", "Cmd:BOOL",
            "Done:BOOL ro", "END_OF_BATCH:BOOL", "Set_0:DINT[4]", "Set_1:Udt_1{" + String.join(", ", udtMembers(1)) + "}"));
        for (int i = 2; i < readWrite; i++) {
            members.add("Set_" + i + ":DINT");
        }
        for (int i = 0; i < readOnly; i++) {
            members.add("Out_" + i + ":REAL ro");
        }
        return members;
    }

    private static void assertDeclaredMembers(JsonObject result, Map<String, List<String>> types, int instances) {
        int checked = 0;
        for (JsonObject tag : tags(result)) {
            List<String> declared = types.get(tag.get("data_type").getAsString());
            if (declared != null) {
                assertThat(members(tag)).as("members of %s", tag.get("name").getAsString())
                    .containsExactlyElementsOf(declared);
                checked++;
            }
        }
        assertThat(checked).as("UDT and AOI instances checked").isEqualTo(instances);
    }

    /** One line per member: name, type, dimensions, read-only, and what is inside it. */
    private static List<String> members(JsonObject node) {
        List<String> lines = new ArrayList<>();
        if (node.has("udt_members")) {
            for (JsonElement e : node.getAsJsonArray("udt_members")) {
                JsonObject m = e.getAsJsonObject();
                String type = m.get("data_type").getAsString();
                String line = m.get("name").getAsString() + ":" + type
                    + (m.has("dimensions") ? "[" + m.get("dimensions").getAsString() + "]" : "")
                    + (m.has("read_only") && m.get("read_only").getAsBoolean() ? " ro" : "");
                if (m.has("udt_members")) {
                    // built-in types have their own tests; here it is enough that they expanded
                    line += type.startsWith("Udt_") ? "{" + String.join(", ", members(m)) + "}" : "{*}";
                }
                lines.add(line);
            }
        }
        return lines;
    }

    // ---------------------------------------------------------------------------------------
    // Helpers (no name from a site file)
    // ---------------------------------------------------------------------------------------

    private static List<JsonObject> tags(JsonObject result) {
        List<JsonObject> all = new ArrayList<>();
        if (result.has("global_tags")) {
            result.getAsJsonArray("global_tags").forEach(t -> all.add(t.getAsJsonObject()));
        }
        if (result.has("programs")) {
            for (JsonElement p : result.getAsJsonArray("programs")) {
                p.getAsJsonObject().getAsJsonArray("tags").forEach(t -> all.add(t.getAsJsonObject()));
            }
        }
        return all;
    }

    /** No instance, at any depth, shows a member its AOI declares with ExternalAccess None. */
    private static void assertNoHiddenMembers(JsonObject result) {
        Map<String, List<String>> hidden = new LinkedHashMap<>();
        for (JsonElement a : result.getAsJsonArray("aois")) {
            JsonObject aoi = a.getAsJsonObject();
            for (JsonElement e : aoi.getAsJsonArray("members")) {
                JsonObject m = e.getAsJsonObject();
                if (m.has("hidden")) {
                    hidden.computeIfAbsent(aoi.get("name").getAsString(), k -> new ArrayList<>())
                        .add(m.get("name").getAsString());
                }
            }
        }
        assertThat(hidden).as("AOIs with hidden members").isNotEmpty();
        tags(result).forEach(tag -> assertNoHiddenMembers(tag, hidden));
    }

    private static void assertNoHiddenMembers(JsonObject node, Map<String, List<String>> hidden) {
        List<String> notAllowed = hidden.get(node.get("data_type").getAsString());
        if (notAllowed != null) {
            assertThat(memberNames(node)).as("members of %s", node.get("name").getAsString())
                .doesNotContainAnyElementsOf(notAllowed);
        }
        if (node.has("udt_members")) {
            node.getAsJsonArray("udt_members").forEach(m -> assertNoHiddenMembers(m.getAsJsonObject(), hidden));
        }
    }

    private static void assertNoRungArtefacts(JsonObject result) {
        List<JsonObject> allTags = tags(result);
        assertThat(allTags).isNotEmpty();
        for (JsonObject tag : allTags) {
            assertRungFree(tag);
        }
    }

    private static void assertRungFree(JsonObject node) {
        String name = node.get("name").getAsString();
        String dataType = node.get("data_type").getAsString();
        assertThat(RUNG_NAMES).as("tag/member named like a rung token: %s", name).doesNotContain(name);
        assertThat(MNEMONIC_TYPES)
            .as("tag/member '%s' typed as a ladder mnemonic: %s", name, dataType)
            .doesNotContain(dataType);
        if (node.has("udt_members")) {
            for (JsonElement m : node.getAsJsonArray("udt_members")) {
                assertRungFree(m.getAsJsonObject());
            }
        }
    }

    private static JsonObject findByName(JsonArray array, String name) {
        for (JsonElement e : array) {
            JsonObject obj = e.getAsJsonObject();
            if (name.equals(obj.get("name").getAsString())) {
                return obj;
            }
        }
        throw new AssertionError("element '" + name + "' not found");
    }

    private static List<String> memberNames(JsonObject node) {
        List<String> names = new ArrayList<>();
        if (node.has("udt_members")) {
            for (JsonElement m : node.getAsJsonArray("udt_members")) {
                names.add(m.getAsJsonObject().get("name").getAsString());
            }
        }
        return names;
    }
}
