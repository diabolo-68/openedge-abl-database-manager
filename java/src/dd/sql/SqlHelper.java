package dd.sql;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.io.OutputStreamWriter;
import java.io.PrintWriter;
import java.io.Reader;
import java.math.BigDecimal;
import java.math.BigInteger;
import java.nio.charset.StandardCharsets;
import java.sql.Blob;
import java.sql.Clob;
import java.sql.Connection;
import java.sql.DatabaseMetaData;
import java.sql.Driver;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.ResultSetMetaData;
import java.sql.SQLException;
import java.sql.SQLWarning;
import java.sql.Statement;
import java.sql.Types;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Properties;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.regex.Pattern;

/**
 * SQL engine of OpenEdge ABL - Database Manager: runs OpenEdge SQL-92 statements through the JDBC driver of the
 * OpenEdge runtime ($DLC/java/openedge.jar, on the class path). One process = one connection.
 *
 * Protocol: one JSON object per line on stdin {id, method, params}, one per line on stdout {id, result} or
 * {id, error: {message, sqlState, code}}. "cancel" is handled at once; the other requests run one after the other.
 */
public final class SqlHelper {
  private static final String DRIVER = "com.ddtek.jdbc.openedge.OpenEdgeDriver";
  /** statements a read-only connection may run */
  private static final Pattern READ_ONLY = Pattern.compile("^(select|values)\\b(?![\\s\\S]*\\bfor\\s+update\\b)[\\s\\S]*", Pattern.CASE_INSENSITIVE);

  private final PrintWriter out = new PrintWriter(new OutputStreamWriter(System.out, StandardCharsets.UTF_8), false);
  private final ExecutorService worker = Executors.newSingleThreadExecutor();
  private Connection conn;
  private boolean readOnly;
  private int queryTimeout;
  private volatile Statement running;
  private final Map<Integer, Cursor> cursors = new HashMap<Integer, Cursor>();
  private int nextCursor = 1;

  private static final class Cursor {
    final Statement stmt;
    final ResultSet rs;
    final int columns;
    final int[] types;
    /** a row read ahead to know whether there are more */
    List<Object> pending;

    Cursor(Statement stmt, ResultSet rs, int columns, int[] types) {
      this.stmt = stmt;
      this.rs = rs;
      this.columns = columns;
      this.types = types;
    }
  }

  public static void main(String[] args) throws Exception {
    new SqlHelper().run();
  }

  private void run() throws Exception {
    BufferedReader in = new BufferedReader(new InputStreamReader(System.in, StandardCharsets.UTF_8));
    String line;
    while ((line = in.readLine()) != null) {
      if (line.trim().isEmpty()) continue;
      final Map<String, Object> req;
      try {
        req = asMap(Json.parse(line));
      } catch (RuntimeException e) {
        send(null, null, error(e));
        continue;
      }
      final Object id = req.get("id");
      final String method = String.valueOf(req.get("method"));
      final Map<String, Object> params = req.get("params") instanceof Map ? asMap(req.get("params")) : new HashMap<String, Object>();
      if ("cancel".equals(method)) {
        send(id, cancel(), null);
        continue;
      }
      if ("exit".equals(method)) break;
      worker.submit(new Runnable() {
        public void run() {
          try {
            send(id, dispatch(method, params), null);
          } catch (Throwable e) {
            send(id, null, error(e));
          }
        }
      });
    }
    worker.shutdown();
    try {
      worker.awaitTermination(5, java.util.concurrent.TimeUnit.SECONDS);
    } finally {
      closeQuietly();
      System.exit(0);
    }
  }

  @SuppressWarnings("unchecked")
  private static Map<String, Object> asMap(Object o) {
    if (!(o instanceof Map)) throw new IllegalArgumentException("a JSON object is expected");
    return (Map<String, Object>) o;
  }

  private synchronized void send(Object id, Object result, Map<String, Object> err) {
    Map<String, Object> m = new LinkedHashMap<String, Object>();
    m.put("id", id);
    if (err != null) m.put("error", err);
    else m.put("result", result);
    out.println(Json.write(m));
    out.flush();
  }

  private static Map<String, Object> error(Throwable e) {
    Map<String, Object> m = new LinkedHashMap<String, Object>();
    String msg = e.getMessage();
    m.put("message", msg == null || msg.isEmpty() ? e.getClass().getName() : msg);
    if (e instanceof SQLException) {
      SQLException s = (SQLException) e;
      m.put("sqlState", s.getSQLState());
      m.put("code", s.getErrorCode());
    }
    return m;
  }

  private Object dispatch(String method, Map<String, Object> p) throws Exception {
    if ("hello".equals(method)) return hello();
    if ("connect".equals(method)) return connect(p);
    if ("execute".equals(method)) return execute(p);
    if ("fetch".equals(method)) return fetch(p);
    if ("closeCursor".equals(method)) return closeCursor(p);
    if ("commit".equals(method)) {
      connection().commit();
      return true;
    }
    if ("rollback".equals(method)) {
      connection().rollback();
      return true;
    }
    if ("setAutoCommit".equals(method)) {
      connection().setAutoCommit(Boolean.TRUE.equals(p.get("value")));
      return true;
    }
    throw new IllegalArgumentException("Unknown method '" + method + "'");
  }

  private Connection connection() {
    if (conn == null) throw new IllegalStateException("Not connected");
    return conn;
  }

  private Object hello() {
    Map<String, Object> m = new LinkedHashMap<String, Object>();
    m.put("javaVersion", System.getProperty("java.version"));
    m.put("javaHome", System.getProperty("java.home"));
    return m;
  }

  private Object connect(Map<String, Object> p) throws Exception {
    Driver driver = (Driver) Class.forName(DRIVER).newInstance();
    Properties props = new Properties();
    if (p.get("user") != null) props.setProperty("user", String.valueOf(p.get("user")));
    if (p.get("password") != null) props.setProperty("password", String.valueOf(p.get("password")));
    String url = String.valueOf(p.get("url"));
    Connection c = driver.connect(url, props);
    if (c == null) throw new SQLException("The OpenEdge JDBC driver does not accept " + url);
    readOnly = Boolean.TRUE.equals(p.get("readOnly"));
    queryTimeout = p.get("queryTimeout") instanceof BigDecimal ? ((BigDecimal) p.get("queryTimeout")).intValue() : 0;
    c.setAutoCommit(!Boolean.FALSE.equals(p.get("autoCommit")));
    if (p.get("isolation") instanceof BigDecimal) c.setTransactionIsolation(((BigDecimal) p.get("isolation")).intValue());
    if (readOnly) {
      try {
        c.setReadOnly(true);
      } catch (SQLException ignored) {
        // not supported by every driver version: the statements are checked anyway
      }
    }
    // unqualified names: PUB (the ABL tables) instead of the schema of the user
    if (p.get("schema") instanceof String && !((String) p.get("schema")).isEmpty()) {
      Statement st = c.createStatement();
      try {
        st.execute("SET SCHEMA '" + ((String) p.get("schema")).replace("'", "''") + "'");
      } finally {
        st.close();
      }
      if (!c.getAutoCommit()) c.commit();
    }
    conn = c;
    DatabaseMetaData md = c.getMetaData();
    Map<String, Object> m = new LinkedHashMap<String, Object>();
    m.put("product", md.getDatabaseProductName() + " " + md.getDatabaseProductVersion());
    m.put("driver", md.getDriverName() + " " + md.getDriverVersion());
    m.put("user", md.getUserName());
    m.put("autoCommit", c.getAutoCommit());
    m.put("javaVersion", System.getProperty("java.version"));
    return m;
  }

  /** true when a read-only connection may run the statement (comments already removed by the caller) */
  static boolean allowedReadOnly(String sql) {
    return READ_ONLY.matcher(sql.trim()).matches();
  }

  private Object execute(Map<String, Object> p) throws Exception {
    Connection c = connection();
    String sql = String.valueOf(p.get("sql"));
    String check = p.get("check") == null ? sql : String.valueOf(p.get("check"));
    if (readOnly && !allowedReadOnly(check)) throw new SQLException("Read-only connection: only SELECT statements can run", "25006");
    int maxRows = p.get("maxRows") instanceof BigDecimal ? ((BigDecimal) p.get("maxRows")).intValue() : 1000;
    @SuppressWarnings("unchecked")
    List<Object> values = p.get("params") instanceof List ? (List<Object>) p.get("params") : new ArrayList<Object>();
    closeCursors();
    long start = System.nanoTime();
    Statement st = values.isEmpty() ? c.createStatement() : c.prepareStatement(sql);
    Map<String, Object> r = new LinkedHashMap<String, Object>();
    boolean keep = false;
    try {
      if (queryTimeout > 0) st.setQueryTimeout(queryTimeout);
      boolean isRs;
      running = st;
      if (values.isEmpty()) isRs = st.execute(sql);
      else {
        PreparedStatement ps = (PreparedStatement) st;
        for (int k = 0; k < values.size(); k++) {
          Object v = values.get(k);
          if (v == null) ps.setNull(k + 1, Types.VARCHAR);
          else ps.setObject(k + 1, v instanceof BigDecimal ? v : String.valueOf(v));
        }
        isRs = ps.execute();
      }
      if (isRs) {
        ResultSet rs = st.getResultSet();
        ResultSetMetaData md = rs.getMetaData();
        int n = md.getColumnCount();
        int[] types = new int[n];
        List<Object> cols = new ArrayList<Object>();
        for (int k = 1; k <= n; k++) {
          types[k - 1] = md.getColumnType(k);
          Map<String, Object> col = new LinkedHashMap<String, Object>();
          col.put("name", md.getColumnName(k));
          col.put("label", md.getColumnLabel(k));
          col.put("type", md.getColumnTypeName(k));
          col.put("numeric", isNumeric(types[k - 1]));
          col.put("precision", md.getPrecision(k));
          col.put("scale", md.getScale(k));
          cols.add(col);
        }
        Cursor cur = new Cursor(st, rs, n, types);
        r.put("kind", "rows");
        r.put("columns", cols);
        List<Object> rows = read(cur, maxRows);
        r.put("rows", rows);
        boolean more = cur.pending != null;
        r.put("more", more);
        if (more) {
          int id = nextCursor++;
          cursors.put(id, cur);
          r.put("cursor", id);
          keep = true;
        }
      } else {
        r.put("kind", "count");
        r.put("count", st.getUpdateCount());
      }
      r.put("warnings", warnings(st.getWarnings()));
      r.put("autoCommit", c.getAutoCommit());
      r.put("durationMs", (System.nanoTime() - start) / 1000000L);
      return r;
    } finally {
      // OpenEdge does most of the work while the rows are read: cancellable until here
      running = null;
      if (!keep) st.close();
    }
  }

  private Object fetch(Map<String, Object> p) throws Exception {
    int id = ((BigDecimal) p.get("cursor")).intValue();
    int maxRows = p.get("maxRows") instanceof BigDecimal ? ((BigDecimal) p.get("maxRows")).intValue() : 1000;
    Cursor cur = cursors.get(id);
    if (cur == null) throw new IllegalStateException("The result is closed: run the statement again");
    Map<String, Object> r = new LinkedHashMap<String, Object>();
    running = cur.stmt;
    try {
      r.put("rows", read(cur, maxRows));
    } finally {
      running = null;
    }
    boolean more = cur.pending != null;
    r.put("more", more);
    if (!more) {
      cursors.remove(id);
      cur.stmt.close();
    }
    return r;
  }

  private Object closeCursor(Map<String, Object> p) throws Exception {
    Cursor cur = cursors.remove(((BigDecimal) p.get("cursor")).intValue());
    if (cur != null) cur.stmt.close();
    return true;
  }

  private void closeCursors() {
    for (Cursor cur : cursors.values()) {
      try {
        cur.stmt.close();
      } catch (SQLException ignored) {
        // closing anyway
      }
    }
    cursors.clear();
  }

  private Object cancel() {
    Statement st = running;
    if (st == null) return false;
    try {
      st.cancel();
      return true;
    } catch (SQLException e) {
      return false;
    }
  }

  /** Up to max rows, plus one read ahead (pending) to know whether there are more */
  private List<Object> read(Cursor cur, int max) throws Exception {
    List<Object> rows = new ArrayList<Object>();
    if (cur.pending != null) {
      rows.add(cur.pending);
      cur.pending = null;
    }
    while (cur.rs.next()) {
      List<Object> row = new ArrayList<Object>(cur.columns);
      for (int k = 1; k <= cur.columns; k++) row.add(value(cur.rs, k, cur.types[k - 1]));
      if (rows.size() >= max) {
        cur.pending = row;
        break;
      }
      rows.add(row);
    }
    return rows;
  }

  private static boolean isNumeric(int t) {
    switch (t) {
      case Types.TINYINT: case Types.SMALLINT: case Types.INTEGER: case Types.BIGINT:
      case Types.DECIMAL: case Types.NUMERIC: case Types.REAL: case Types.FLOAT: case Types.DOUBLE:
        return true;
      default:
        return false;
    }
  }

  private static final BigInteger MAX_SAFE = BigInteger.valueOf(9007199254740991L);

  /** JSON value of a column: numbers that JavaScript can hold exactly, else text */
  private static Object value(ResultSet rs, int k, int type) throws Exception {
    Object v = rs.getObject(k);
    if (v == null) return null;
    if (v instanceof Integer || v instanceof Short || v instanceof Byte) return v;
    if (v instanceof Long || v instanceof BigInteger) {
      BigInteger b = new BigInteger(v.toString());
      return b.abs().compareTo(MAX_SAFE) <= 0 ? v : v.toString();
    }
    if (v instanceof BigDecimal) return ((BigDecimal) v).toPlainString();
    if (v instanceof Double || v instanceof Float) return v;
    if (v instanceof Boolean) return v;
    if (v instanceof byte[]) return bytes((byte[]) v);
    if (v instanceof Clob) {
      Clob c = (Clob) v;
      long len = c.length();
      Reader r = c.getCharacterStream();
      char[] buf = new char[(int) Math.min(len, 32000)];
      int n = r.read(buf);
      r.close();
      String s = n > 0 ? new String(buf, 0, n) : "";
      return len > s.length() ? s + "… (" + len + " characters)" : s;
    }
    if (v instanceof Blob) return "(BLOB, " + ((Blob) v).length() + " bytes)";
    return v.toString();
  }

  private static String bytes(byte[] b) {
    StringBuilder s = new StringBuilder("0x");
    for (int k = 0; k < Math.min(b.length, 32); k++) s.append(String.format("%02X", b[k]));
    if (b.length > 32) s.append("… (").append(b.length).append(" bytes)");
    return s.toString();
  }

  private static List<Object> warnings(SQLWarning w) {
    List<Object> l = new ArrayList<Object>();
    for (SQLWarning x = w; x != null && l.size() < 20; x = x.getNextWarning()) l.add(x.getMessage());
    return l;
  }

  private void closeQuietly() {
    closeCursors();
    if (conn != null) {
      try {
        // an open transaction is rolled back, never committed by accident
        if (!conn.getAutoCommit()) conn.rollback();
        conn.close();
      } catch (SQLException ignored) {
        // exiting
      }
    }
  }
}
