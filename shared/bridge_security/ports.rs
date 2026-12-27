pub const DEFAULT_BRIDGE_PORT: u16 = 18321;
pub const RESERVED_TEST_PORT: u16 = 18322;

// 通常起動とテスト専用ポートが衝突する設定はコンパイル時に拒否する。
const _: () = assert!(DEFAULT_BRIDGE_PORT != RESERVED_TEST_PORT);
