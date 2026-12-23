package com.inductiveautomation.logixemulator.gateway.device;

import org.eclipse.milo.opcua.stack.core.NodeIds;
import org.eclipse.milo.opcua.stack.core.types.builtin.unsigned.Unsigned;
import org.junit.jupiter.api.Test;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

class WriteValueConverterTest {

    @Test
    void textFollowsTheNodesOwnType() {
        assertThat(WriteValueConverter.fromText("42", NodeIds.Int32)).isEqualTo(42);
        assertThat(WriteValueConverter.fromText("7", NodeIds.SByte)).isEqualTo((byte) 7);
        assertThat(WriteValueConverter.fromText("12.5", NodeIds.Float)).isEqualTo(12.5f);
        assertThat(WriteValueConverter.fromText("200", NodeIds.Byte)).isEqualTo(Unsigned.ubyte(200));
        assertThat(WriteValueConverter.fromText("FALSE", NodeIds.Boolean)).isEqualTo(Boolean.FALSE);
        assertThat(WriteValueConverter.fromText("hi", NodeIds.String)).isEqualTo("hi");
    }

    @Test
    void textThatDoesNotFitIsRefusedWithAPlainMessage() {
        assertThatThrownBy(() -> WriteValueConverter.fromText("abc", NodeIds.Int32))
            .hasMessageContaining("'abc' is not a valid DINT value").hasMessageContaining("Enter a whole number from -2147483648 to 2147483647.");
        assertThatThrownBy(() -> WriteValueConverter.fromText("abc", NodeIds.Boolean)).hasMessageContaining("true, false, 1 or 0");
        assertThatThrownBy(() -> WriteValueConverter.fromText("300", NodeIds.SByte)).hasMessageContaining("from -128 to 127");
        assertThatThrownBy(() -> WriteValueConverter.fromText("-1", NodeIds.Byte)).isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> WriteValueConverter.fromText("NaN", NodeIds.Float)).hasMessageContaining("NaN and infinity are refused");
        assertThatThrownBy(() -> WriteValueConverter.fromText("Infinity", NodeIds.Double)).hasMessageContaining("refused");
        assertThatThrownBy(() -> WriteValueConverter.fromText("1", NodeIds.DateTime)).hasMessageContaining("cannot be written");
    }

    @Test
    void typedClientValuesMustMatchTheNode() {
        WriteValueConverter.checkTyped(5, NodeIds.Int32);
        assertThatThrownBy(() -> WriteValueConverter.checkTyped("text", NodeIds.Int32)).hasMessageContaining("takes a DINT value");
        assertThatThrownBy(() -> WriteValueConverter.checkTyped(5, NodeIds.Float)).isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> WriteValueConverter.checkTyped(Float.NaN, NodeIds.Float)).hasMessageContaining("refused");
        assertThatThrownBy(() -> WriteValueConverter.checkTyped(null, NodeIds.Int32)).isInstanceOf(IllegalArgumentException.class);
    }
}
