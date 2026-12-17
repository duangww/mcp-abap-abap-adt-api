CLASS zbakcl_demo01 DEFINITION
  PUBLIC
  FINAL
  CREATE PUBLIC .

  PUBLIC SECTION.

    INTERFACES if_http_extension .
  PROTECTED SECTION.
  PRIVATE SECTION.

    TYPES:
      BEGIN OF ty_material,
        matnr TYPE string,
        maktx TYPE string,
      END OF ty_material,
      tt_material TYPE STANDARD TABLE OF ty_material WITH EMPTY KEY,
      BEGIN OF ty_response,
        code    TYPE string,
        message TYPE string,
        count   TYPE i,
        data    TYPE tt_material,
      END OF ty_response.

    CONSTANTS:
      gc_default_rows TYPE i VALUE 10,
      gc_max_rows     TYPE i VALUE 100.

    "! 按物料号（可带 * 通配符）查询，返回物料编码 + 物料描述的 XML
    METHODS get_materiel_info
      IMPORTING
        !io_request   TYPE REF TO if_http_request
      RETURNING
        VALUE(rv_xml) TYPE string .

    METHODS build_xml
      IMPORTING
        !is_resp      TYPE ty_response
      RETURNING
        VALUE(rv_xml) TYPE string .
ENDCLASS.



CLASS zbakcl_demo01 IMPLEMENTATION.


  METHOD if_http_extension~handle_request.

    DATA(lv_xml) = get_materiel_info( server->request ).

    server->response->set_header_field(
      name  = 'Content-Type'
      value = 'text/xml; charset=utf-8' ).
    server->response->set_cdata( lv_xml ).
    server->response->set_status( code = 200 reason = 'OK' ).

  ENDMETHOD.


  METHOD get_materiel_info.

    DATA: ls_resp      TYPE ty_response,
          lr_matnr     TYPE RANGE OF matnr,
          lv_matnr_in  TYPE matnr,
          lv_matnr_out TYPE matnr,
          lv_rows      TYPE i.

    TRY.
        " 参数：matnr 物料号（可选，支持 *）；rows 返回行数（可选，默认 10，最大 100）
        DATA(lv_matnr_str) = io_request->get_form_field( 'matnr' ).
        DATA(lv_rows_str)  = io_request->get_form_field( 'rows' ).

        lv_rows = gc_default_rows.
        IF lv_rows_str IS NOT INITIAL AND lv_rows_str CO '0123456789'.
          lv_rows = lv_rows_str.
          IF lv_rows < 1.
            lv_rows = gc_default_rows.
          ELSEIF lv_rows > gc_max_rows.
            lv_rows = gc_max_rows.
          ENDIF.
        ENDIF.

        IF lv_matnr_str IS NOT INITIAL.
          TRANSLATE lv_matnr_str TO UPPER CASE.
          IF lv_matnr_str CA '*+'.
            APPEND VALUE #( sign = 'I' option = 'CP' low = lv_matnr_str ) TO lr_matnr.
          ELSE.
            lv_matnr_in = lv_matnr_str.
            CALL FUNCTION 'CONVERSION_EXIT_MATN1_INPUT'
              EXPORTING
                input        = lv_matnr_in
              IMPORTING
                output       = lv_matnr_out
              EXCEPTIONS
                length_error = 1
                OTHERS       = 2.
            IF sy-subrc <> 0.
              lv_matnr_out = lv_matnr_in.
            ENDIF.
            APPEND VALUE #( sign = 'I' option = 'EQ' low = lv_matnr_out ) TO lr_matnr.
          ENDIF.
        ENDIF.

        SELECT m~matnr, t~maktx
          FROM mara AS m
          LEFT OUTER JOIN makt AS t
            ON t~matnr = m~matnr
           AND t~spras = @sy-langu
          WHERE m~matnr IN @lr_matnr
          ORDER BY m~matnr
          INTO TABLE @DATA(lt_db)
          UP TO @lv_rows ROWS.

        LOOP AT lt_db INTO DATA(ls_db).
          APPEND VALUE #( matnr = |{ ls_db-matnr ALPHA = OUT }|
                          maktx = ls_db-maktx ) TO ls_resp-data.
        ENDLOOP.

        ls_resp-code    = 'S'.
        ls_resp-message = COND #( WHEN ls_resp-data IS INITIAL THEN '未查到数据' ELSE '成功' ).
        ls_resp-count   = lines( ls_resp-data ).

      CATCH cx_root INTO DATA(lx_root).
        CLEAR ls_resp-data.
        ls_resp-code    = 'E'.
        ls_resp-message = lx_root->get_text( ).
        ls_resp-count   = 0.
    ENDTRY.

    rv_xml = build_xml( ls_resp ).

  ENDMETHOD.


  METHOD build_xml.

    DATA(lo_ixml) = cl_ixml=>create( ).
    DATA(lo_doc)  = lo_ixml->create_document( ).

    DATA(lo_root) = lo_doc->create_simple_element(
                      name   = 'response'
                      parent = lo_doc ).

    lo_doc->create_simple_element(
      name   = 'code'
      value  = is_resp-code
      parent = lo_root ).
    lo_doc->create_simple_element(
      name   = 'message'
      value  = is_resp-message
      parent = lo_root ).
    lo_doc->create_simple_element(
      name   = 'count'
      value  = |{ is_resp-count }|
      parent = lo_root ).

    DATA(lo_data) = lo_doc->create_simple_element(
                      name   = 'data'
                      parent = lo_root ).

    LOOP AT is_resp-data INTO DATA(ls_mat).
      DATA(lo_item) = lo_doc->create_simple_element(
                        name   = 'item'
                        parent = lo_data ).
      lo_doc->create_simple_element(
        name   = 'matnr'
        value  = ls_mat-matnr
        parent = lo_item ).
      lo_doc->create_simple_element(
        name   = 'maktx'
        value  = ls_mat-maktx
        parent = lo_item ).
    ENDLOOP.

    DATA(lo_encoding) = lo_ixml->create_encoding(
                          character_set = 'utf-8'
                          byte_order    = 0 ).
    lo_doc->set_encoding( lo_encoding ).

    DATA(lo_stream) = lo_ixml->create_stream_factory( )->create_ostream_cstring( string = rv_xml ).
    lo_stream->set_pretty_print( abap_true ).
    lo_doc->render( ostream = lo_stream ).

  ENDMETHOD.
ENDCLASS.
