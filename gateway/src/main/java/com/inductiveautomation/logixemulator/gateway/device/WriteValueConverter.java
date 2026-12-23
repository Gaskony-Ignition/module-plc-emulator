package com.inductiveautomation.logixemulator.gateway.device;

import org.eclipse.milo.opcua.stack.core.NodeIds;
import org.eclipse.milo.opcua.stack.core.types.builtin.NodeId;
import org.eclipse.milo.opcua.stack.core.types.builtin.unsigned.UByte;
import org.eclipse.milo.opcua.stack.core.types.builtin.unsigned.UInteger;
import org.eclipse.milo.opcua.stack.core.types.builtin.unsigned.ULong;
import org.eclipse.milo.opcua.stack.core.types.builtin.unsigned.UShort;
import org.eclipse.milo.opcua.stack.core.types.builtin.unsigned.Unsigned;

/**
 * Decides whether a value may be stored in a node, using the node's own OPC UA data type (never a type the
 * caller names), so a write cannot change the type clients read. Both the REST write (text from a person)
 * and an OPC UA client write (an already typed value) go through here.
 *
 * <p>REAL and LREAL refuse NaN and infinity. A Logix controller can hold IEEE 754 special values in a REAL,
 * but no source confirming a tag <em>write</em> of one is accepted was available when this was written, and
 * an emulator that stores one hands every bound screen a value it cannot display, so the write is refused.</p>
 */
public final class WriteValueConverter {
    private WriteValueConverter() { }

    /** Converts text from the REST route to the Java type of {@code dataType}; throws with a plain message if it does not fit. */
    public static Object fromText(String text, NodeId dataType) {
        String t = text == null ? "" : text.trim();
        String name = typeName(dataType);
        try {
            if (NodeIds.Boolean.equals(dataType)) {
                if (t.equalsIgnoreCase("true") || t.equals("1")) {
                    return Boolean.TRUE;
                }
                if (t.equalsIgnoreCase("false") || t.equals("0")) {
                    return Boolean.FALSE;
                }
                throw new IllegalArgumentException("'" + text + "' is not a valid BOOL value. Enter true, false, 1 or 0.");
            } else if (NodeIds.SByte.equals(dataType)) {
                return Byte.parseByte(t);
            } else if (NodeIds.Int16.equals(dataType)) {
                return Short.parseShort(t);
            } else if (NodeIds.Int32.equals(dataType)) {
                return Integer.parseInt(t);
            } else if (NodeIds.Int64.equals(dataType)) {
                return Long.parseLong(t);
            } else if (NodeIds.Byte.equals(dataType)) {
                return Unsigned.ubyte(t);
            } else if (NodeIds.UInt16.equals(dataType)) {
                return Unsigned.ushort(t);
            } else if (NodeIds.UInt32.equals(dataType)) {
                return Unsigned.uint(t);
            } else if (NodeIds.UInt64.equals(dataType)) {
                return Unsigned.ulong(t);
            } else if (NodeIds.Float.equals(dataType)) {
                return finite(Float.parseFloat(t), text, name);
            } else if (NodeIds.Double.equals(dataType)) {
                return finite(Double.parseDouble(t), text, name);
            } else if (NodeIds.String.equals(dataType)) {
                return text;
            }
        } catch (NumberFormatException e) {
            throw new IllegalArgumentException("'" + text + "' is not a valid " + name + " value. " + range(dataType), e);
        }
        throw new IllegalArgumentException("This tag has a data type (" + name + ") that cannot be written. Write one of its members instead.");
    }

    /** Checks a typed value from an OPC UA client against the node's data type; throws with a plain message if it does not fit. */
    public static void checkTyped(Object value, NodeId dataType) {
        String name = typeName(dataType);
        Class<?> want = javaType(dataType);
        if (want == null) {
            throw new IllegalArgumentException("This tag has a data type (" + name + ") that cannot be written.");
        }
        if (value == null || !want.isInstance(value)) {
            throw new IllegalArgumentException("A " + name + " tag takes a " + name + " value, not "
                + (value == null ? "nothing" : value.getClass().getSimpleName()) + ".");
        }
        if (value instanceof Float f) {
            finite(f, f.toString(), name);
        } else if (value instanceof Double d) {
            finite(d, d.toString(), name);
        }
    }

    /** What to enter, naming the type's own range. */
    private static String range(NodeId t) {
        if (NodeIds.SByte.equals(t)) {
            return "Enter a whole number from -128 to 127.";
        } else if (NodeIds.Byte.equals(t)) {
            return "Enter a whole number from 0 to 255.";
        } else if (NodeIds.Int16.equals(t)) {
            return "Enter a whole number from -32768 to 32767.";
        } else if (NodeIds.UInt16.equals(t)) {
            return "Enter a whole number from 0 to 65535.";
        } else if (NodeIds.Int32.equals(t)) {
            return "Enter a whole number from -2147483648 to 2147483647.";
        } else if (NodeIds.UInt32.equals(t)) {
            return "Enter a whole number from 0 to 4294967295.";
        } else if (NodeIds.Int64.equals(t)) {
            return "Enter a whole number from -9223372036854775808 to 9223372036854775807.";
        } else if (NodeIds.UInt64.equals(t)) {
            return "Enter a whole number from 0 to 18446744073709551615.";
        } else if (NodeIds.Float.equals(t)) {
            return "Enter a number between -3.4028235E38 and 3.4028235E38, such as 12.5.";
        }
        return "Enter a number between -1.7976931348623157E308 and 1.7976931348623157E308, such as 12.5.";
    }

    private static Object finite(float v, String text, String name) {
        if (Float.isNaN(v) || Float.isInfinite(v)) {
            throw new IllegalArgumentException("'" + text + "' is not accepted for a " + name + " tag: NaN and infinity are refused. Enter an ordinary number such as 12.5.");
        }
        return v;
    }

    private static Object finite(double v, String text, String name) {
        if (Double.isNaN(v) || Double.isInfinite(v)) {
            throw new IllegalArgumentException("'" + text + "' is not accepted for a " + name + " tag: NaN and infinity are refused. Enter an ordinary number such as 12.5.");
        }
        return v;
    }

    private static Class<?> javaType(NodeId t) {
        if (NodeIds.Boolean.equals(t)) {
            return Boolean.class;
        } else if (NodeIds.SByte.equals(t)) {
            return Byte.class;
        } else if (NodeIds.Byte.equals(t)) {
            return UByte.class;
        } else if (NodeIds.Int16.equals(t)) {
            return Short.class;
        } else if (NodeIds.UInt16.equals(t)) {
            return UShort.class;
        } else if (NodeIds.Int32.equals(t)) {
            return Integer.class;
        } else if (NodeIds.UInt32.equals(t)) {
            return UInteger.class;
        } else if (NodeIds.Int64.equals(t)) {
            return Long.class;
        } else if (NodeIds.UInt64.equals(t)) {
            return ULong.class;
        } else if (NodeIds.Float.equals(t)) {
            return Float.class;
        } else if (NodeIds.Double.equals(t)) {
            return Double.class;
        } else if (NodeIds.String.equals(t)) {
            return String.class;
        }
        return null;
    }

    private static String typeName(NodeId t) {
        if (NodeIds.Boolean.equals(t)) {
            return "BOOL";
        } else if (NodeIds.SByte.equals(t)) {
            return "SINT";
        } else if (NodeIds.Byte.equals(t)) {
            return "USINT";
        } else if (NodeIds.Int16.equals(t)) {
            return "INT";
        } else if (NodeIds.UInt16.equals(t)) {
            return "UINT";
        } else if (NodeIds.Int32.equals(t)) {
            return "DINT";
        } else if (NodeIds.UInt32.equals(t)) {
            return "UDINT";
        } else if (NodeIds.Int64.equals(t)) {
            return "LINT";
        } else if (NodeIds.UInt64.equals(t)) {
            return "ULINT";
        } else if (NodeIds.Float.equals(t)) {
            return "REAL";
        } else if (NodeIds.Double.equals(t)) {
            return "LREAL";
        } else if (NodeIds.String.equals(t)) {
            return "STRING";
        }
        return String.valueOf(t);
    }
}
