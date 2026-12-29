package com.inductiveautomation.logixemulator.gateway.parser;

/**
 * Invented L5K exports standing in for the two site exports the parser was written against
 * (L5K-GRAMMAR.md §3.8): the same instance counts per kind of tag and the same block nesting, about the same
 * number of lines and half the bytes, CRLF and tabs. The names of programs, tags and members are made up here;
 * the Rockwell keywords and built-in type names are the format's own.
 */
final class SiteShapedL5K {

    /** File C's three programs that have tags: 17 (13 FBD + 4 AOI), 5 (AOI) and 7 (6 FBD + 1 AOI). */
    static final String FBD_AND_BLOCKS = "Mixers";
    static final String BLOCKS = "Hoppers";
    static final String MIXED = "Gates";

    private static final String[] ATOMICS = {"DINT", "REAL", "BOOL", "INT", "SINT", "STRING"};
    private static final String[] PREDEFINED = {"TIMER", "COUNTER", "MESSAGE", "CONTROL"};

    private final StringBuilder out = new StringBuilder();

    private SiteShapedL5K() {
    }

    /** 27 UDTs, 137 AOIs, 1224 controller tags (572 aliases, 12 arrays), 3 programs with no tags. */
    static String fileA() {
        SiteShapedL5K f = new SiteShapedL5K();
        f.open("SiteA");
        f.udts(27);
        // 20 None locals in each of 137 AOIs: 2740, the same order as the site file's 2632
        for (int a = 0; a < 137; a++) {
            f.aoi(a, 2, 2, 20, 500);
        }
        f.line(1, "TAG");
        for (int i = 0; i < 251; i++) {
            f.aoiTag("Block_" + i, i % 137);
        }
        for (int i = 0; i < 30; i++) {
            f.line(2, "Unit_" + i + " : Udt_" + (i % 27) + " (Description := \"unit " + i + "\");");
        }
        f.predefined(118);
        f.atomics(241);
        f.line(2, "Pair : DINT[2] (RADIX := Decimal) := [0,0];");
        for (int i = 0; i < 10; i++) {
            f.strings("Words_" + i, 5);
        }
        f.strings("Messages", 50);
        for (int i = 0; i < 572; i++) {
            // a bit of a tag, a channel of the analog input module Rack, and a whole tag
            String target = switch (i % 3) {
                case 0 -> "Value_" + (i % 241) + "." + (i % 8) + " (RADIX := Decimal)";
                case 1 -> "Rack:1:I.Ch" + (i % 16) + "Data (RADIX := Float)";
                default -> "Value_" + (i % 241) + " (RADIX := Decimal)";
            };
            f.line(2, "Link_" + i + " OF " + target + ";");
        }
        f.line(1, "END_TAG");
        for (String program : new String[] {"Area_1", "Area_2", "Area_3"}) {
            f.program(program, () -> { });
        }
        return f.close();
    }

    /** 11 UDTs, 13 AOIs, 545 controller tags (2 arrays of UDT), 7 programs, three of them with 17, 5 and 7 tags. */
    static String fileC() {
        SiteShapedL5K f = new SiteShapedL5K();
        f.open("SiteC");
        f.udts(11);
        // 13 AOIs sharing 220 Read/Write, 79 Read Only and 255 None locals
        for (int a = 0; a < 13; a++) {
            f.aoi(a, share(220, a), share(79, a), share(255, a), 2200);
        }
        f.line(1, "TAG");
        for (int i = 0; i < 96; i++) {
            f.aoiTag("Block_" + i, i % 13);
        }
        for (int i = 0; i < 3; i++) {
            f.line(2, "Unit_" + i + " : Udt_" + i + ";");
        }
        f.line(2, "Bank_A : Udt_3[45];");
        f.line(2, "Bank_B : Udt_4[40];");
        f.predefined(7);
        f.fbdTags("Ctl_", 21);
        f.atomics(416);
        f.line(1, "END_TAG");
        f.program(FBD_AND_BLOCKS, () -> {
            f.fbdTags("Fb_", 13);
            for (int i = 0; i < 4; i++) {
                f.aoiTag("Local_" + i, i);
            }
        });
        f.program(BLOCKS, () -> {
            for (int i = 0; i < 5; i++) {
                f.aoiTag("Local_" + i, i);
            }
        });
        f.program(MIXED, () -> {
            f.fbdTags("Fb_", 6);
            f.aoiTag("Local_0", 0);
        });
        for (String program : new String[] {"Spare_1", "Spare_2", "Spare_3", "Spare_4"}) {
            f.program(program, () -> { });
        }
        return f.close();
    }

    /** How many of {@code total} locals AOI number {@code aoi} of file C declares. */
    static int share(int total, int aoi) {
        return total / 13 + (aoi < total % 13 ? 1 : 0);
    }

    private void line(int depth, String text) {
        out.append("\t".repeat(depth)).append(text).append("\r\n");
    }

    private void open(String controller) {
        line(0, "(* Generated for a unit test. *)");
        line(0, "IE_VER := 2.11;");
        line(0, "");
        line(0, "CONTROLLER " + controller + " (ProcessorType := \"1756-L83E\",");
        line(3, "Description := \"wraps over two lines\")");
        line(1, "MODULE Rack (Parent := \"Local\", CatalogNumber := \"1756-IF16\")");
        line(2, "CONNECTION Standard (Rate := 20000)");
        line(2, "END_CONNECTION");
        line(1, "END_MODULE");
    }

    /** Every second UDT nests the one before it. */
    private void udts(int count) {
        for (int u = 0; u < count; u++) {
            line(1, "DATATYPE Udt_" + u + " (FamilyType := NoFamily)");
            line(2, "DINT Count;");
            line(2, "REAL Level (Description := \"level\");");
            line(2, "TIMER Delay;");
            line(2, "DINT History[10];");
            line(2, "SINT ZZZZZZZZZZUdt" + u + " (Hidden := 1);");
            line(2, "BIT Running ZZZZZZZZZZUdt" + u + " : 0;");
            line(2, "BIT Fault ZZZZZZZZZZUdt" + u + " : 1;");
            if (u % 2 == 1) {
                line(2, "Udt_" + (u - 1) + " Child;");
            }
            line(1, "END_DATATYPE");
        }
    }

    private void aoi(int number, int readWrite, int readOnly, int none, int rungs) {
        line(1, "ADD_ON_INSTRUCTION_DEFINITION Aoi_" + number + " (Revision := \"1.0\",");
        line(3, "Description := \"invented block\")");
        line(2, "PARAMETERS");
        line(3, "EnableIn : BOOL (Usage := Input, Visible := No, ExternalAccess := Read Only);");
        line(3, "EnableOut : BOOL (Usage := Output, Visible := No, ExternalAccess := Read Only);");
        line(3, "Cmd : BOOL (Usage := Input, ExternalAccess := Read/Write);");
        line(3, "Done : BOOL (Usage := Output, ExternalAccess := Read Only);");
        // a name that starts like a block terminator and is not one
        line(3, "END_OF_BATCH : BOOL (Usage := Input, ExternalAccess := Read/Write);");
        line(3, "Ref : DINT (Usage := InOut);");
        line(2, "END_PARAMETERS");
        line(2, "LOCAL_TAGS");
        line(3, "Set_0 : DINT[4] (ExternalAccess := Read/Write);");
        line(3, "Set_1 : Udt_1 (ExternalAccess := Read/Write);");
        for (int i = 2; i < readWrite; i++) {
            line(3, "Set_" + i + " : DINT (ExternalAccess := Read/Write, DefaultData := 0);");
        }
        for (int i = 0; i < readOnly; i++) {
            line(3, "Out_" + i + " : REAL (ExternalAccess := Read Only, DefaultData := 0.00000000e+000);");
        }
        // one of the hidden locals is a DINT[30]
        line(3, "Trace_Log : DINT[30] (ExternalAccess := None,");
        line(6, "DefaultData := [0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0]);");
        for (int i = 1; i < none; i++) {
            line(3, "Hidden_" + i + " : DINT (ExternalAccess := None, DefaultData := 0);");
        }
        line(2, "END_LOCAL_TAGS");
        ladder("Logic", rungs);
        line(1, "END_ADD_ON_INSTRUCTION_DEFINITION");
    }

    /** Rungs have the shape of a tag declaration ({@code N: XIC(...);}), so only the block around them tells them apart. */
    private void ladder(String routine, int rungs) {
        String[] rung = {"XIC(Cmd)OTE(Done);", "XIO(Done)TON(Delay,?,?);", "EQ(Ref,0)MOV(0,Ref);", "LBL(Again)COP(Ref,Ref,1);",
            "XIC(Cmd)MSG(Request);", "OTL(Done)MUL(Ref,2,Ref);"};
        line(2, "ROUTINE " + routine);
        line(3, "RC: \"a comment that runs on");
        line(0, "TAG and keeps going\";");
        for (int i = 0; i < rungs; i++) {
            line(3, "N: " + rung[i % rung.length]);
        }
        line(2, "END_ROUTINE");
    }

    private void aoiTag(String name, int aoi) {
        line(2, name + " : Aoi_" + aoi + " (Description := \"instance\");");
    }

    private void predefined(int count) {
        for (int i = 0; i < count; i++) {
            String type = PREDEFINED[i % PREDEFINED.length];
            if ("MESSAGE".equals(type)) {
                line(2, "Request_" + i + " : MESSAGE (MessageType := CIP Data Table Read,");
                line(6, "RequestedLength := 1,");
                line(6, "ConnectionPath := \"1,0\");");
            } else {
                line(2, "Timing_" + i + " : " + type + " := [0,5000,0];");
            }
        }
    }

    private void atomics(int count) {
        for (int i = 0; i < count; i++) {
            String type = ATOMICS[i % ATOMICS.length];
            String value = "STRING".equals(type) ? "[5,'hello$00$00']" : "REAL".equals(type) ? "0.00000000e+000" : "0";
            line(2, "Value_" + i + " : " + type + " (Description := \"value; with : punctuation\") := " + value + ";");
        }
    }

    private void strings(String name, int length) {
        line(2, name + " : STRING[" + length + "] := [");
        for (int i = 0; i < length; i++) {
            line(4, "[2,'a;$00']" + (i + 1 < length ? "," : "];"));
        }
    }

    private void fbdTags(String prefix, int count) {
        String[] types = {"FBD_TIMER", "FBD_COMPARE", "FBD_ONESHOT"};
        for (int i = 0; i < count; i++) {
            line(2, prefix + i + " : " + types[i % types.length] + " (ExternalAccess := Read/Write) := [0,0,0,0,0];");
        }
    }

    private void program(String name, Runnable tags) {
        line(1, "PROGRAM " + name + " (MAIN := \"Logic\")");
        line(2, "TAG");
        tags.run();
        line(2, "END_TAG");
        ladder("Logic", 20);
        line(2, "FBD_ROUTINE Flow (SheetSize := \"Letter (8.5x11in)\")");
        line(3, "SHEET (Name := \"\")");
        line(3, "END_SHEET");
        line(2, "END_FBD_ROUTINE");
        line(1, "END_PROGRAM");
    }

    private String close() {
        line(1, "TASK Periodic (Type := CONTINUOUS)");
        line(1, "END_TASK");
        line(0, "CONFIG ASCII() END_CONFIG");
        line(0, "END_CONTROLLER");
        return out.toString();
    }
}
